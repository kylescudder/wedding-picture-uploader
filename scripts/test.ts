// `bun run test`: every non-browser test, against a disposable PostgreSQL and
// Garage (see scripts/test-services.ts), then a check that none went missing.
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'

import { cleanupOnSignal, garageKey, startServices } from './test-services'
import { verifyJunit } from './verify-results'

const report = '.artifacts/unit/junit.xml'
const filters = process.argv.slice(2)
const services = await startServices('unit')
cleanupOnSignal(services.cleanup)

let exitCode = 1
try {
  rmSync(report, { force: true })
  mkdirSync('.artifacts/unit', { recursive: true })
  const files = [...new Bun.Glob('tests/*.test.ts').scanSync('.')]
    .sort()
    .map((file) => `./${file}`)
  const child = spawn(
    'bun',
    [
      'test',
      ...files,
      '--reporter=junit',
      `--reporter-outfile=${report}`,
      ...filters
    ],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        TEST_DATABASE_URL: services.databaseUrl,
        TEST_S3_ENDPOINT: services.storage.endpoint,
        TEST_S3_BUCKET: services.storage.bucket,
        TEST_S3_ACCESS_KEY_ID: garageKey.S3_ACCESS_KEY_ID,
        TEST_S3_SECRET_ACCESS_KEY: garageKey.S3_SECRET_ACCESS_KEY
      }
    }
  )
  exitCode = await new Promise<number>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code) => resolve(code ?? 1))
  })
  if (exitCode === 0) {
    if (filters.length)
      console.log('Partial run: the minimum test count was not enforced.')
    else if (!verifyJunit(report)) exitCode = 1
  }
} finally {
  services.cleanup()
}
process.exit(exitCode)
