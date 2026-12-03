/**
 * Photos live in the app's bucket on Herman's private Garage (S3-compatible)
 * store. Garage is only reachable on the platform-storage network, so the app
 * uploads and serves every photo itself.
 *
 * Settings use Bun's standard S3 variables: S3_ENDPOINT, S3_REGION,
 * S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY.
 */
export type StoredPhoto = {
  body: ReadableStream<Uint8Array>
  type: string
  size: number
  etag: string
}

export type PhotoStore = {
  /** Streams the body into the bucket; a stream that errors stores nothing. */
  put(
    key: string,
    body: ReadableStream<Uint8Array> | Uint8Array,
    type: string
  ): Promise<void>
  /** Null when the key does not exist. */
  get(key: string): Promise<StoredPhoto | null>
  delete(key: string): Promise<void>
}

const settingNames = [
  'S3_ENDPOINT',
  'S3_BUCKET',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY'
] as const

export function s3PhotoStore(
  env: Record<string, string | undefined> = process.env
): PhotoStore {
  const missing = settingNames.filter((name) => !env[name])
  if (missing.length)
    throw new Error(`Photo storage is not configured: ${missing.join(', ')}`)
  const client = new Bun.S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION || 'garage',
    bucket: env.S3_BUCKET,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY
  })
  return {
    async put(key, body, type) {
      await client
        .file(key)
        .write(body instanceof Uint8Array ? body : new Response(body), {
          type
        })
    },
    async get(key) {
      const file = client.file(key)
      try {
        const { type, size, etag } = await file.stat()
        return { body: file.stream(), type, size, etag }
      } catch (error) {
        if ((error as { code?: string }).code === 'NoSuchKey') return null
        throw error
      }
    },
    async delete(key) {
      await client.file(key).delete()
    }
  }
}

let store: PhotoStore | undefined
export function photoStore() {
  return (store ??= s3PhotoStore())
}
