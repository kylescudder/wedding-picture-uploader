/**
 * One-off: copies every gallery photo still on UploadThing into the app's
 * Garage bucket under its UploadThing key, checks the copy byte for byte
 * (SHA-256 of the download and of a read-back), then points the gallery row
 * at /api/photos/<key>. Safe to re-run: rows already moved are skipped, and a
 * row is only changed after its copy is verified.
 *
 *   docker compose exec -T web bun scripts/copy-uploadthing-photos.ts
 *
 * Prints counts and keys only, never credentials.
 */
import postgres from 'postgres'

import { s3PhotoStore } from '../src/server/photo-store'

const legacyUrl =
  /^https:\/\/(?:utfs\.io|[a-z0-9]+\.ufs\.sh)\/f\/([A-Za-z0-9][A-Za-z0-9._-]{0,199})$/
// Tests point this at a local stand-in; production downloads the stored URL.
const rewrite = process.env.LEGACY_PHOTO_BASE_URL

const sql = postgres(process.env.DATABASE_URL!, {
  max: 1,
  connect_timeout: 2,
  onnotice: () => {}
})
const store = s3PhotoStore()

async function sha256(stream: ReadableStream<Uint8Array>) {
  const hasher = new Bun.CryptoHasher('sha256')
  let size = 0
  const reader = stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    hasher.update(value)
    size += value.byteLength
  }
  return { hash: hasher.digest('hex'), size }
}

// The type UploadThing sent, or one recognised from the first bytes.
function photoType(header: string | null, head: Uint8Array) {
  const type = header?.split(';')[0]?.trim().toLowerCase()
  if (type?.startsWith('image/') || type?.startsWith('video/')) return type
  const bytes = Buffer.from(head)
  const ascii = (a: number, b: number) =>
    bytes.subarray(a, b).toString('latin1')
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])))
    return 'image/jpeg'
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    return 'image/png'
  if (ascii(0, 4) === 'GIF8') return 'image/gif'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp'
  if (ascii(4, 8) === 'ftyp')
    return ['heic', 'heix', 'heim', 'heis'].includes(ascii(8, 12))
      ? 'image/heic'
      : 'image/heif'
  return type || 'application/octet-stream'
}

const rows = await sql<{ id: string; key: string }[]>`
  SELECT id, key FROM "guest-image" ORDER BY id
`
let copied = 0
let moved = 0
const failed: string[] = []
for (const row of rows) {
  if (row.key.startsWith('/api/photos/')) {
    moved++
    continue
  }
  const match = legacyUrl.exec(row.key)
  if (!match) {
    failed.push(`${row.id} (not an UploadThing URL)`)
    continue
  }
  const key = match[1]!
  try {
    const response = await fetch(rewrite ? rewrite + key : row.key)
    if (!response.ok || !response.body)
      throw new Error(`UploadThing returned ${response.status}`)
    const reader = response.body.getReader()
    const first = await reader.read()
    const head = first.value ?? new Uint8Array()
    const type = photoType(response.headers.get('content-type'), head)
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        if (head.byteLength) controller.enqueue(head)
        if (first.done) controller.close()
      },
      async pull(controller) {
        const { done, value } = await reader.read()
        if (done) controller.close()
        else controller.enqueue(value)
      }
    })
    const [toStore, toHash] = body.tee()
    const [, downloaded] = await Promise.all([
      store.put(key, toStore, type),
      sha256(toHash)
    ])
    if (!downloaded.size) throw new Error('UploadThing returned an empty file')
    const stored = await store.get(key)
    if (!stored) throw new Error('not found after upload')
    const readBack = await sha256(stored.body)
    if (readBack.size !== downloaded.size || readBack.hash !== downloaded.hash)
      throw new Error('read-back did not match')
    await sql`
      UPDATE "guest-image" SET key = ${'/api/photos/' + encodeURIComponent(key)}
      WHERE id = ${row.id} AND key = ${row.key}
    `
    copied++
    console.log(`copied ${key} (${type}, ${downloaded.size} bytes)`)
  } catch (error) {
    failed.push(`${key} (${error instanceof Error ? error.message : 'failed'})`)
  }
}
await sql.end()

console.log(
  `${rows.length} photos, ${copied} copied, ${moved} already moved, ${failed.length} failed`
)
for (const item of failed) console.log(`failed: ${item}`)
process.exit(failed.length ? 1 : 0)
