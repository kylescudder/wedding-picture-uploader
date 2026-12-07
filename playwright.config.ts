import { defineConfig } from '@playwright/test'

const databaseUrl = process.env.TEST_DATABASE_URL
if (!databaseUrl)
  throw new Error(
    'Set TEST_DATABASE_URL to a disposable local PostgreSQL database ending in _test'
  )
const target = new URL(databaseUrl)
if (
  !['127.0.0.1', 'localhost'].includes(target.hostname) ||
  !target.pathname.endsWith('_test')
) {
  throw new Error(
    'E2E tests require a disposable local database ending in _test'
  )
}

// bun run test:e2e picks a free port and puts the app's database and storage
// behind fault proxies (see e2e/run.ts).
const port = process.env.E2E_PORT ?? '3190'
const baseURL = `http://127.0.0.1:${port}`

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: [
    ['list'],
    ['html', { open: 'never' }],
    ['json', { outputFile: '.artifacts/e2e/results.json' }]
  ],
  outputDir: '.artifacts/e2e/test-results',
  use: {
    baseURL,
    browserName: 'chromium',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
    { name: 'mobile', use: { viewport: { width: 390, height: 844 } } }
  ],
  webServer: {
    command: 'bun run db:migrate && bun run build && bun run start',
    url: baseURL,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      DATABASE_URL: process.env.E2E_APP_DATABASE_URL ?? databaseUrl,
      HOST: '127.0.0.1',
      PORT: port
    }
  }
})
