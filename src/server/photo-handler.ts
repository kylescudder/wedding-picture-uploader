import { randomUUID } from 'node:crypto'

import type { PhotoStore } from './photo-store'

export const photosPath = '/api/photos'
// Cloudflare refuses request bodies over 100 MB on Herman's plan.
export const maxPhotoBytes = 95 * 1024 * 1024

type Guest = { id: string; forename: string }
type Settings = {
  findGuest: (id: string) => Promise<Guest | null>
  /** Records the uploaded photo and returns the saved gallery row. */
  savePhoto: (photo: { key: string; guestId: string }) => Promise<unknown>
}

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Keys from this app are `<uuid>.<extension>`; photos copied from UploadThing
// keep their original key (letters, digits, `-`, `_` and `.`).
const keyPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/
export const photoUrl = (key: string) =>
  `${photosPath}/${encodeURIComponent(key)}`

class PhotoError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message)
  }
}

const tooLarge = () => new PhotoError(413, 'photos must be 95 MB or smaller')
const notAPhoto = () =>
  new PhotoError(415, 'only jpg, png, gif, webp and heic photos are allowed')

// Identify the format from its signature, never from the browser's claim.
export function sniffPhoto(head: Uint8Array) {
  const bytes = Buffer.from(head)
  const ascii = (start: number, end: number) =>
    bytes.subarray(start, end).toString('latin1')
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])))
    return { type: 'image/jpeg', extension: 'jpg' }
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    return { type: 'image/png', extension: 'png' }
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a')
    return { type: 'image/gif', extension: 'gif' }
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP')
    return { type: 'image/webp', extension: 'webp' }
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12)
    if (['heic', 'heix', 'heim', 'heis'].includes(brand))
      return { type: 'image/heic', extension: 'heic' }
    if (['mif1', 'msf1', 'heif'].includes(brand))
      return { type: 'image/heif', extension: 'heif' }
  }
  return null
}

/**
 * Reads enough of the body to recognise the format, then hands back a stream
 * of the whole body that errors (so nothing is stored) past the size limit.
 */
async function photoStream(request: Request) {
  const declared = Number(request.headers.get('content-length'))
  if (declared > maxPhotoBytes) throw tooLarge()
  const reader = request.body?.getReader()
  if (!reader) throw new PhotoError(400, 'choose a photo to upload')
  const head: Uint8Array[] = []
  let headSize = 0
  while (headSize < 16) {
    const { done, value } = await reader.read()
    if (done) break
    head.push(value)
    headSize += value.byteLength
  }
  const first = Buffer.concat(head)
  const format = sniffPhoto(first)
  if (!format) {
    await reader.cancel()
    throw notAPhoto()
  }
  let size = first.byteLength
  if (size > maxPhotoBytes) {
    await reader.cancel()
    throw tooLarge()
  }
  let exceeded = false
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(first))
    },
    async pull(controller) {
      const { done, value } = await reader.read()
      if (done) return controller.close()
      size += value.byteLength
      if (size > maxPhotoBytes) {
        exceeded = true
        await reader.cancel()
        return controller.error(tooLarge())
      }
      controller.enqueue(value)
    },
    cancel: (reason) => reader.cancel(reason)
  })
  return { body, format, exceeded: () => exceeded }
}

const jsonHeaders = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff'
}

/**
 * POST /api/photos stores one photo from a signed-in guest (X-Guest-Id) and
 * records it in the gallery. GET /api/photos/<key> serves it to anyone: every
 * guest can see every photo.
 */
export function createPhotoHandler(store: PhotoStore, settings: Settings) {
  const json = (body: unknown, status = 200) =>
    Response.json(body, { status, headers: jsonHeaders })

  async function upload(request: Request) {
    if (request.headers.get('sec-fetch-site') === 'cross-site')
      return json({ error: 'cross-site request refused' }, 403)
    const guestId = request.headers.get('x-guest-id') ?? ''
    if (!uuidPattern.test(guestId))
      return json({ error: 'please sign in again' }, 401)
    const guest = await settings.findGuest(guestId)
    if (!guest) return json({ error: 'please sign in again' }, 401)
    const { body, format, exceeded } = await photoStream(request)
    const key = `${randomUUID()}.${format.extension}`
    try {
      await store.put(key, body, format.type)
    } catch (error) {
      if (exceeded()) throw tooLarge()
      throw error
    }
    try {
      return json(
        await settings.savePhoto({ key: photoUrl(key), guestId: guest.id }),
        201
      )
    } catch (error) {
      await store.delete(key).catch(() => undefined)
      throw error
    }
  }

  async function serve(request: Request, key: string) {
    if (!keyPattern.test(key)) return json({ error: 'not found' }, 404)
    const photo = await store.get(key)
    if (!photo) return json({ error: 'not found' }, 404)
    const headers = {
      'Content-Type': photo.type || 'application/octet-stream',
      // A key is never reused for different content.
      'Cache-Control': 'public, max-age=31536000, immutable',
      ETag: photo.etag,
      'X-Content-Type-Options': 'nosniff',
      // Older uploads were not checked; never let one run as a document.
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin'
    }
    if (
      request.method === 'HEAD' ||
      request.headers.get('if-none-match') === photo.etag
    ) {
      await photo.body.cancel()
      return new Response(null, {
        status: request.method === 'HEAD' ? 200 : 304,
        headers
      })
    }
    return new Response(photo.body, {
      headers: { ...headers, 'Content-Length': String(photo.size) }
    })
  }

  return async (request: Request) => {
    try {
      const { pathname } = new URL(request.url)
      if (pathname === photosPath) {
        if (request.method !== 'POST')
          return json({ error: 'method not allowed' }, 405)
        return await upload(request)
      }
      if (pathname.startsWith(photosPath + '/')) {
        if (request.method !== 'GET' && request.method !== 'HEAD')
          return json({ error: 'method not allowed' }, 405)
        let key: string
        try {
          key = decodeURIComponent(pathname.slice(photosPath.length + 1))
        } catch {
          return json({ error: 'not found' }, 404)
        }
        return await serve(request, key)
      }
      return json({ error: 'not found' }, 404)
    } catch (error) {
      if (error instanceof PhotoError)
        return json({ error: error.message }, error.status)
      // Never expose storage or database details in errors.
      console.error('Photo request failed')
      return json(
        { error: 'failed to handle this photo, please try again' },
        500
      )
    }
  }
}
