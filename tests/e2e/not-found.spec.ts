import { expect, test, type Page } from '@playwright/test'
import postgres from 'postgres'

const sql = postgres(process.env.TEST_DATABASE_URL!, {
  max: 1,
  connect_timeout: 2,
  onnotice: () => {}
})
const guestId = '00000000-0000-4000-8000-000000000102'

test.beforeAll(async () => {
  await sql`INSERT INTO guest (id, forename) VALUES (${guestId}, 'NotFoundTest')
    ON CONFLICT (id) DO UPDATE SET forename = EXCLUDED.forename`
})

test.afterAll(async () => {
  await sql`DELETE FROM guest WHERE id = ${guestId}`
  await sql.end()
})

async function login(page: Page) {
  await page.getByRole('textbox', { name: 'First name' }).fill('NotFoundTest')
  await page.getByRole('button', { name: 'continue', exact: true }).click()
}

async function returnHome(page: Page) {
  await page
    .getByRole('link', { name: 'back to the wedding photos', exact: true })
    .click()
  await expect(page).toHaveURL(/\/$/)
  // The home page has no heading; its introduction and upload button show it.
  await expect(
    page.getByText(
      'please upload any photos and videos you have taken from the day'
    )
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'upload', exact: true })
  ).toBeVisible()
}

test('a signed-in guest at an unknown address sees the not-found page and returns to the photos', async ({
  page
}) => {
  await page.goto('/')
  await login(page)
  await expect(page.getByText('disclaimer', { exact: true })).toBeVisible()

  const response = await page.goto('/no-such-page')
  expect(response?.status()).toBe(404)
  await expect(
    page.getByRole('heading', { name: "this page doesn't exist", exact: true })
  ).toBeVisible()
  await expect(
    page.getByText('the address may be mistyped, or the page may have moved', {
      exact: true
    })
  ).toBeVisible()
  await returnHome(page)
})

test('a signed-out visitor at an unknown address is asked for their name first', async ({
  page
}) => {
  const response = await page.goto('/no-such-page')
  expect(response?.status()).toBe(404)
  await expect(
    page.getByRole('heading', { name: "this page doesn't exist", exact: true })
  ).toHaveCount(0)
  await login(page)
  await expect(
    page.getByRole('heading', { name: "this page doesn't exist", exact: true })
  ).toBeVisible()
  await returnHome(page)
})
