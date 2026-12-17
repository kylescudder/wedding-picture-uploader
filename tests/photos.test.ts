import { describe, expect, test } from 'bun:test'

import {
  createPhotoHandler,
  maxPhotoBytes,
  sniffPhoto
} from '../src/server/photo-handler'
import { s3PhotoStore, type PhotoStore } from '../src/server/photo-store'

const guest = {
  id: '00000000-0000-4000-8000-000000000201',
  forename: 'PhotoTest'
}
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(60).fill(7)])
const png = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108020000009077',
  'hex'
)

// An in-memory stand-in for the Garage bucket that, like Garage, stores
// nothing when the upload stream fails.
function memoryStore() {
  const objects = new Map<string, { body: Uint8Array; type: string }>()
  const store: PhotoStore = {
    async put(key, body, type) {
      const bytes =
        body instanceof Uint8Array
          ? body
          : new Uint8Array(await new Response(body).arrayBuffer())
      objects.set(key, { body: bytes, type })
    },
    async get(key) {
      const object = objects.get(key)
      if (!object) return null
      return {
        body: new Response(object.body as Uint8Array<ArrayBuffer>).body!,
        type: object.type,
        size: object.body.byteLength,
        etag: `"${Bun.hash(object.body).toString(16)}"`
      }
    },
    async delete(key) {
      objects.delete(key)
    }
  }
  return { store, objects }
}

function setup(store: PhotoStore, savePhoto = async (photo: object) => photo) {
  const saved: { key: string; guestId: string }[] = []
  const handler = createPhotoHandler(store, {
    findGuest: async (id) => (id === guest.id ? guest : null),
    savePhoto: async (photo) => {
      saved.push(photo)
      return savePhoto(photo)
    }
  })
  const upload = (body: BodyInit, headers: Record<string, string> = {}) =>
    handler(
      new Request('http://photos.test/api/photos', {
        method: 'POST',
        body,
        headers: { 'X-Guest-Id': guest.id, ...headers }
      })
    )
  const get = (path: string, init?: RequestInit) =>
    handler(new Request('http://photos.test/api/photos/' + path, init))
  return { handler, upload, get, saved }
}

describe('photo uploads', () => {
  test('recognises photo formats from their bytes', () => {
    expect(sniffPhoto(jpeg)?.type).toBe('image/jpeg')
    expect(sniffPhoto(png)?.type).toBe('image/png')
    expect(sniffPhoto(Buffer.from('GIF89a......'))?.type).toBe('image/gif')
    expect(sniffPhoto(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))?.type).toBe(
      'image/webp'
    )
    expect(sniffPhoto(Buffer.from('\0\0\0\x18ftypheic\0\0\0\0'))?.type).toBe(
      'image/heic'
    )
    expect(sniffPhoto(Buffer.from('\0\0\0\x18ftypmif1\0\0\0\0'))?.type).toBe(
      'image/heif'
    )
    expect(sniffPhoto(Buffer.from('<svg onload="alert(1)"/>'))).toBeNull()
    expect(sniffPhoto(Buffer.from('\0\0\0\x18ftypisom\0\0\0\0'))).toBeNull()
  })

  test('a signed-in guest uploads a photo that everyone can then see', async () => {
    const { store, objects } = memoryStore()
    const { upload, get, saved } = setup(store)
    const response = await upload(jpeg, { 'Content-Type': 'image/png' })
    expect(response.status).toBe(201)
    expect(saved).toHaveLength(1)
    expect(saved[0]!.guestId).toBe(guest.id)
    expect(saved[0]!.key).toMatch(/^\/api\/photos\/[0-9a-f-]{36}\.jpg$/)
    expect(await response.json()).toEqual(saved[0]!)
    const key = saved[0]!.key.split('/').pop()!
    // The stored type comes from the bytes, not the browser's claim.
    expect(objects.get(key)?.type).toBe('image/jpeg')

    const served = await get(key)
    expect(served.status).toBe(200)
    expect(served.headers.get('Content-Type')).toBe('image/jpeg')
    expect(served.headers.get('Content-Length')).toBe(String(jpeg.byteLength))
    expect(served.headers.get('Cache-Control')).toBe(
      'public, max-age=31536000, immutable'
    )
    expect(served.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(served.headers.get('Content-Security-Policy')).toBe(
      "default-src 'none'; sandbox"
    )
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(jpeg)
    const etag = served.headers.get('ETag')!
    expect(
      (await get(key, { headers: { 'If-None-Match': etag } })).status
    ).toBe(304)
    const head = await get(key, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
  })

  test('uploads without a known guest, cross-site or of other files are refused', async () => {
    const { store, objects } = memoryStore()
    const { upload, saved } = setup(store)
    expect((await upload(jpeg, { 'X-Guest-Id': '' })).status).toBe(401)
    expect((await upload(jpeg, { 'X-Guest-Id': 'not-a-uuid' })).status).toBe(
      401
    )
    expect(
      (
        await upload(jpeg, {
          'X-Guest-Id': '00000000-0000-4000-8000-000000000999'
        })
      ).status
    ).toBe(401)
    expect(
      (await upload(jpeg, { 'Sec-Fetch-Site': 'cross-site' })).status
    ).toBe(403)
    const svg = await upload('<svg onload="alert(1)"/>', {
      'Content-Type': 'image/png'
    })
    expect(svg.status).toBe(415)
    expect(await svg.json()).toEqual({
      error: 'only jpg, png, gif, webp and heic photos are allowed'
    })
    expect((await upload('')).status).toBe(415)
    expect(objects.size).toBe(0)
    expect(saved).toHaveLength(0)
  })

  test('photos over 95 MB are refused and nothing is stored', async () => {
    const { store, objects } = memoryStore()
    const { upload, saved } = setup(store)
    expect(
      (await upload(jpeg, { 'Content-Length': String(maxPhotoBytes + 1) }))
        .status
    ).toBe(413)
    // A body that is larger than it claims is cut off while streaming.
    let sent = 0
    const chunk = new Uint8Array(8 * 1024 * 1024)
    const oversized = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent === 0) controller.enqueue(jpeg)
        else if (sent > maxPhotoBytes + chunk.byteLength) controller.close()
        else controller.enqueue(chunk)
        sent += sent === 0 ? jpeg.byteLength : chunk.byteLength
      }
    })
    const response = await upload(oversized)
    expect(response.status).toBe(413)
    expect(objects.size).toBe(0)
    expect(saved).toHaveLength(0)
  })

  test('a photo that cannot be recorded is removed from storage', async () => {
    const { store, objects } = memoryStore()
    const { upload } = setup(store, async () => {
      throw new Error('secret database detail')
    })
    const response = await upload(jpeg)
    expect(response.status).toBe(500)
    expect(await response.text()).not.toContain('secret')
    expect(objects.size).toBe(0)
  })

  test('unknown and invalid photo keys are not found', async () => {
    const { store } = memoryStore()
    const { get, handler } = setup(store)
    expect((await get(crypto.randomUUID() + '.jpg')).status).toBe(404)
    expect((await get('..%2Fsecret')).status).toBe(404)
    expect((await get('%E0%A4%A')).status).toBe(404)
    expect(
      (
        await handler(
          new Request('http://photos.test/api/photos/a.jpg', {
            method: 'DELETE'
          })
        )
      ).status
    ).toBe(405)
    expect(
      (await handler(new Request('http://photos.test/api/photos'))).status
    ).toBe(405)
  })
})

// Runs against a real Garage: bun run test starts a disposable one.
if (!process.env.TEST_S3_ENDPOINT)
  throw new Error(
    'TEST_S3_ENDPOINT must point to a local Garage; run the tests with bun run test'
  )
const s3Env = {
  S3_ENDPOINT: process.env.TEST_S3_ENDPOINT,
  S3_REGION: 'garage',
  S3_BUCKET: process.env.TEST_S3_BUCKET || 'wedding-picture-uploader',
  S3_ACCESS_KEY_ID:
    process.env.TEST_S3_ACCESS_KEY_ID || 'GK0000000000000000000000de',
  S3_SECRET_ACCESS_KEY:
    process.env.TEST_S3_SECRET_ACCESS_KEY ||
    '00000000000000000000000000000000000000000000000000000000000000de'
}

describe('photo storage (Garage)', () => {
  test('streams uploads into the bucket and serves them back', async () => {
    const store = s3PhotoStore(s3Env)
    const { upload, get, saved } = setup(store)
    // 12 MB, streamed in 1 MB chunks.
    let sent = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent === 12) return controller.close()
        const part = new Uint8Array(1024 * 1024).fill(sent)
        if (sent === 0) part.set(jpeg)
        controller.enqueue(part)
        sent++
      }
    })
    expect((await upload(body)).status).toBe(201)
    const key = saved[0]!.key.split('/').pop()!
    const served = await get(key)
    expect(served.status).toBe(200)
    expect(served.headers.get('Content-Type')).toBe('image/jpeg')
    expect((await served.arrayBuffer()).byteLength).toBe(12 * 1024 * 1024)
    await store.delete(key)
    expect(await store.get(key)).toBeNull()
  })

  test('an oversized upload leaves nothing in the bucket', async () => {
    const real = s3PhotoStore(s3Env)
    const attempted: string[] = []
    const { upload, saved } = setup({
      ...real,
      put: (key, body, type) => {
        attempted.push(key)
        return real.put(key, body, type)
      }
    })
    let sent = 0
    const chunk = new Uint8Array(8 * 1024 * 1024)
    const oversized = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent === 0) controller.enqueue(jpeg)
        else if (sent > maxPhotoBytes + chunk.byteLength) controller.close()
        else controller.enqueue(chunk)
        sent += sent === 0 ? jpeg.byteLength : chunk.byteLength
      }
    })
    expect((await upload(oversized)).status).toBe(413)
    expect(saved).toHaveLength(0)
    // The upload reached Garage and was abandoned without creating an object.
    expect(attempted).toHaveLength(1)
    expect(await real.get(attempted[0]!)).toBeNull()
  })
})
