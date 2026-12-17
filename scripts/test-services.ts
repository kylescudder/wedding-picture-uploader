// Disposable PostgreSQL and Garage for the test runners. Never reads the
// application's DATABASE_URL or S3_* settings, and only ever touches its own
// data directory and its own uniquely named Garage container.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port
      server.close(() => resolve(port))
    })
  })

export function run(command: string[], env = process.env) {
  const result = spawnSync(command[0]!, command.slice(1), {
    env,
    stdio: 'inherit'
  })
  if (result.status !== 0)
    throw new Error(`${command[0]} failed (${result.status})`)
}

/** Refuses anything but a local database whose name ends in _test. */
export function assertDisposableDatabase(url: string, variable: string) {
  const target = new URL(url)
  if (
    !['localhost', '127.0.0.1'].includes(target.hostname) ||
    !target.pathname.endsWith('_test')
  )
    throw new Error(
      `${variable} must name a disposable local database ending in _test`
    )
}

// The development-only key from .env.example and ./start-storage.sh.
export const garageKey = {
  S3_ACCESS_KEY_ID: 'GK0000000000000000000000de',
  S3_SECRET_ACCESS_KEY:
    '00000000000000000000000000000000000000000000000000000000000000de'
}

export type Services = {
  databaseUrl: string
  storage: { endpoint: string; bucket: string }
  cleanup: () => void
}

/**
 * Uses TEST_DATABASE_URL when set (CI passes its service container), else
 * starts a throwaway cluster with initdb. Uses TEST_S3_ENDPOINT when set,
 * else starts a throwaway Garage container that is removed afterwards.
 */
export async function startServices(name: string): Promise<Services> {
  const cleanups: (() => void)[] = []
  const cleanup = () => {
    for (const step of cleanups.splice(0).reverse()) {
      try {
        step()
      } catch (error) {
        console.error(`Cleanup step failed: ${String(error)}`)
      }
    }
  }
  try {
    const databaseUrl = await database(name, cleanups)
    const storage = await garage(name, cleanups)
    return { databaseUrl, storage, cleanup }
  } catch (error) {
    cleanup()
    throw error
  }
}

async function database(name: string, cleanups: (() => void)[]) {
  const external = process.env.TEST_DATABASE_URL
  if (external) {
    assertDisposableDatabase(external, 'TEST_DATABASE_URL')
    return external
  }
  const temp = mkdtempSync(join(tmpdir(), `${name}-`))
  cleanups.push(() => rmSync(temp, { recursive: true, force: true }))
  const port = await freePort()
  // Homebrew PostgreSQL refuses to start without a locale in the environment.
  const pgEnv = { ...process.env, LC_ALL: 'C', LANG: 'C' }
  const data = join(temp, 'data')
  run(
    [
      'initdb',
      '-D',
      data,
      '-U',
      'postgres',
      '--auth=trust',
      '--locale=C',
      '-E',
      'UTF8'
    ],
    pgEnv
  )
  run(
    [
      'pg_ctl',
      '-D',
      data,
      '-l',
      join(temp, 'postgres.log'),
      '-o',
      `-h 127.0.0.1 -p ${port} -k ''`,
      '-w',
      'start'
    ],
    pgEnv
  )
  cleanups.push(() =>
    spawnSync('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop'], {
      env: pgEnv,
      stdio: 'ignore'
    })
  )
  const database = `${name.replaceAll('-', '_')}_test`
  run([
    'createdb',
    '-h',
    '127.0.0.1',
    '-p',
    String(port),
    '-U',
    'postgres',
    database
  ])
  return `postgres://postgres@127.0.0.1:${port}/${database}`
}

async function garage(name: string, cleanups: (() => void)[]) {
  const bucket = `wedding-picture-uploader-${name}`
  const external = process.env.TEST_S3_ENDPOINT
  if (external) {
    const url = new URL(external)
    if (!['localhost', '127.0.0.1'].includes(url.hostname))
      throw new Error('TEST_S3_ENDPOINT must be a local Garage')
    // ./start-storage.sh only creates and grants this bucket by default.
    return {
      endpoint: external,
      bucket: process.env.TEST_S3_BUCKET || 'wedding-picture-uploader'
    }
  }
  // Unique per run, so a developer's own Garage and parallel runs in other
  // checkouts are never reused or disturbed.
  const container = `wpu-garage-${name}-${process.pid}`
  cleanups.push(() => {
    spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' })
    spawnSync(
      'docker',
      ['volume', 'rm', '-f', `${container}-meta`, `${container}-data`],
      { stdio: 'ignore' }
    )
  })
  const port = await freePort()
  run(['./start-storage.sh'], {
    ...process.env,
    GARAGE_NAME: container,
    S3_PORT: String(port),
    S3_BUCKET: bucket
  })
  return { endpoint: `http://127.0.0.1:${port}`, bucket }
}

/** Runs cleanup on Ctrl-C or termination as well as on normal exit. */
export function cleanupOnSignal(cleanup: () => void) {
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.on(signal, () => {
      cleanup()
      process.exit(130)
    })
}
