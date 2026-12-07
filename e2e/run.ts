// `bun run test:e2e`: builds and starts the production app against a
// disposable PostgreSQL and Garage (see scripts/test-services.ts) reached
// through fault proxies, runs Playwright, then checks no test went missing.
// Never reads the application's DATABASE_URL or S3_* settings.
import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'

import {
  cleanupOnSignal,
  freePort,
  garageKey,
  startServices
} from '../scripts/test-services'
import { verifyPlaywright } from '../scripts/verify-results'
import { faultControl, faultProxy } from './fault-proxy'

const results = '.artifacts/e2e/results.json'
const filters = process.argv.slice(2)
const services = await startServices('e2e')
const closers: (() => Promise<void>)[] = []
const cleanup = () => {
  for (const close of closers.splice(0)) void close()
  services.cleanup()
}
cleanupOnSignal(cleanup)

let exitCode = 1
let child: ReturnType<typeof spawn> | undefined
try {
  const database = new URL(services.databaseUrl)
  const storage = new URL(services.storage.endpoint)
  const databaseProxy = await faultProxy(
    database.hostname,
    Number(database.port || 5432)
  )
  const storageProxy = await faultProxy(storage.hostname, Number(storage.port))
  const control = await faultControl({
    database: databaseProxy,
    storage: storageProxy
  })
  closers.push(databaseProxy.close, storageProxy.close, control.close)
  const appDatabase = new URL(services.databaseUrl)
  appDatabase.hostname = '127.0.0.1'
  appDatabase.port = String(databaseProxy.port)

  rmSync(results, { force: true })
  child = spawn('bunx', ['--no-install', 'playwright', 'test', ...filters], {
    stdio: 'inherit',
    env: {
      ...process.env,
      // Fixtures connect directly; the app goes through the proxies.
      TEST_DATABASE_URL: services.databaseUrl,
      E2E_APP_DATABASE_URL: appDatabase.href,
      E2E_FAULTS_URL: control.url,
      E2E_PORT: String(await freePort()),
      S3_ENDPOINT: `http://127.0.0.1:${storageProxy.port}`,
      S3_REGION: 'garage',
      S3_BUCKET: services.storage.bucket,
      ...garageKey
    }
  })
  exitCode = await new Promise<number>((resolve, reject) => {
    child!.once('error', reject)
    child!.once('exit', (code) => resolve(code ?? 1))
  })
  if (exitCode === 0) {
    if (filters.length)
      console.log('Partial run: the minimum test count was not enforced.')
    else if (!verifyPlaywright(results)) exitCode = 1
  }
} finally {
  child?.kill('SIGTERM')
  cleanup()
}
process.exit(exitCode)
