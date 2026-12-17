import {
  expect,
  test,
  type APIRequestContext,
  type Page
} from '@playwright/test'
import { readFile } from 'node:fs/promises'
import postgres from 'postgres'

const sql = postgres(process.env.TEST_DATABASE_URL!, {
  max: 1,
  connect_timeout: 2,
  onnotice: () => {}
})
const guestId = '00000000-0000-4000-8000-000000000101'
const otherGuestId = '00000000-0000-4000-8000-000000000102'
const fixtureGuests = [guestId, otherGuestId]

// e2e/run.ts puts the app's PostgreSQL and Garage behind proxies that tests
// can take down; the app itself runs unchanged.
const faults = process.env.E2E_FAULTS_URL
if (!faults) throw new Error('Run the end-to-end tests with bun run test:e2e')
async function setService(name: 'database' | 'storage', state: 'up' | 'down') {
  const response = await fetch(`${faults}/${name}/${state}`, { method: 'POST' })
  expect(response.status).toBe(204)
}

test.beforeAll(async () => {
  await sql`INSERT INTO guest (id, forename)
    VALUES (${guestId}, 'WeddingTest'), (${otherGuestId}, 'SecondTest')
    ON CONFLICT (id) DO UPDATE SET forename = EXCLUDED.forename`
})

test.beforeEach(async () => {
  await sql`DELETE FROM "guest-image" WHERE "guestId" IN ${sql(fixtureGuests)}`
})

test.afterEach(async () => {
  await setService('database', 'up')
  await setService('storage', 'up')
})

test.afterAll(async () => {
  await sql`DELETE FROM guest WHERE id IN ${sql(fixtureGuests)}`
  await sql.end()
})

async function savedRows(guest = guestId) {
  return sql`SELECT key FROM "guest-image" WHERE "guestId" = ${guest}`
}

async function login(page: Page, forename = 'WeddingTest') {
  await page.goto('/')
  await page.getByRole('textbox', { name: 'First name' }).fill(forename)
  await page.getByRole('button', { name: 'continue', exact: true }).click()
  await expect(page.getByText('disclaimer', { exact: true })).toBeVisible()
  await expect(page.locator('input[type=file]')).toBeAttached()
}

// Valid 1x1 PNGs in different colours, so each upload is a distinct photo.
const pngs: Record<number, string> = {
  16: '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c631070680000013400d153e4d4ed0000000049454e44ae426082',
  32: '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c635070680000016400e1c713c9f60000000049454e44ae426082',
  48: '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c633070680000019400f133032be60000000049454e44ae426082',
  64: '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63707068000001c40101258bc50c0000000049454e44ae426082',
  80: '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63087068000001f40111572c51350000000049454e44ae426082',
  96: '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63487068000002240121305bf8400000000049454e44ae426082',
  112: '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63287068000002540131257e01d00000000049454e44ae426082',
  128: '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63687068000002840141266046db0000000049454e44ae426082'
}
const png = (red: number) => Buffer.from(pngs[red]!, 'hex')

// Login, uploads to the app's storage (a disposable local Garage), gallery,
// reloads and database records are all real; nothing is stubbed.
async function uploadPhoto(
  request: APIRequestContext,
  body: Buffer,
  guest = guestId
) {
  return request.post('/api/photos', {
    data: body,
    headers: { 'Content-Type': 'image/png', 'X-Guest-Id': guest }
  })
}

// After an outage, postgres.js hands out each pooled connection the outage
// closed one more time, so up to four requests (the pool size) can still fail
// once the database is back. Guests can retry; check they recover within that.
async function retryAfterOutage(
  action: () => Promise<void>,
  recovered: () => Promise<void>
) {
  for (let attempt = 1; ; attempt++) {
    await action()
    try {
      return await recovered()
    } catch (error) {
      if (attempt === 5) throw error
    }
  }
}

const thumbnailsBy = (page: Page, forename = 'weddingtest') =>
  page.getByRole('img', { name: `uploaded by ${forename}`, exact: true })

test('guest login trims names, ignores case, and survives a reload', async ({
  page
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  const name = page.getByRole('textbox', { name: 'First name' })
  await name.fill('  wEdDiNgTeSt  ')
  await name.press('Enter')
  await expect(page.getByText('disclaimer', { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByText('disclaimer', { exact: true })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'First name' })).toHaveCount(0)
  expect(errors).toEqual([])
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true)
})

test('unknown names show the existing error and remain on the login screen', async ({
  page
}) => {
  await page.goto('/')
  await page
    .getByRole('textbox', { name: 'First name' })
    .fill('UnknownWeddingTest')
  await page.getByRole('button', { name: 'continue', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText(
    'Guest not found. Please check the name and try again.'
  )
  await expect(page.getByRole('textbox', { name: 'First name' })).toBeEnabled()
  await expect(page.locator('input[type=file]')).toHaveCount(0)
})

test('invalid saved guest data returns to login', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.setItem('guest', '{broken-json'))
  await page.reload()
  await expect(page.getByRole('textbox', { name: 'First name' })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('guest'))).toBeNull()
})

test('a saved guest who no longer exists cannot upload', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() =>
    localStorage.setItem(
      'guest',
      JSON.stringify({
        id: '00000000-0000-4000-8000-000000000404',
        forename: 'Departed'
      })
    )
  )
  await page.reload()
  await expect(page.getByText('disclaimer', { exact: true })).toBeVisible()
  const [{ count: before }] =
    await sql`SELECT count(*)::int AS count FROM "guest-image"`
  await page.locator('input[type=file]').setInputFiles({
    name: 'photo.png',
    mimeType: 'image/png',
    buffer: png(0x10)
  })
  await expect(
    page.getByText('1 photo could not be uploaded', { exact: true })
  ).toBeVisible()
  await expect(page.getByText('photo.png: please sign in again')).toBeVisible()
  await expect(page.getByText(/successfully uploaded/)).toHaveCount(0)
  const [{ count: after }] =
    await sql`SELECT count(*)::int AS count FROM "guest-image"`
  expect(after).toBe(before)
})

test('sign-in reports a database outage and works once it recovers', async ({
  page
}) => {
  await page.goto('/')
  await setService('database', 'down')
  const name = page.getByRole('textbox', { name: 'First name' })
  await name.fill('WeddingTest')
  await page.getByRole('button', { name: 'continue', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText('Failed to validate guest')
  await expect(name).toBeEnabled()
  await expect(page.locator('input[type=file]')).toHaveCount(0)

  await setService('database', 'up')
  await retryAfterOutage(
    () => page.getByRole('button', { name: 'continue', exact: true }).click(),
    () =>
      expect(page.getByText('disclaimer', { exact: true })).toBeVisible({
        timeout: 2_000
      })
  )
})

test('a guest with no photos yet sees an empty gallery they can upload to', async ({
  page
}) => {
  const gallery = page.waitForResponse('**/api/images')
  await login(page)
  const response = await gallery
  expect(response.status()).toBe(200)
  expect(
    (await response.json()).filter((image: { guestId: string }) =>
      fixtureGuests.includes(image.guestId)
    )
  ).toEqual([])
  await expect(thumbnailsBy(page)).toHaveCount(0)
  await expect(page.getByText('failed to load images')).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: 'upload', exact: true })
  ).toBeEnabled()
})

test('the gallery renders stored photos and the modal supports navigation and dismissal', async ({
  page,
  request
}) => {
  expect((await uploadPhoto(request, png(0x10))).status()).toBe(201)
  expect((await uploadPhoto(request, png(0x20))).status()).toBe(201)
  await login(page)
  const thumbnails = page.getByRole('img', {
    name: 'uploaded by weddingtest',
    exact: true
  })
  await expect(thumbnails).toHaveCount(2)
  await thumbnails.first().click()
  const modal = page.getByRole('dialog', { name: 'Wedding photo' })
  await expect(modal).toBeVisible()
  await expect(
    modal.getByText('uploaded by weddingtest', { exact: true })
  ).toBeVisible()
  const firstImage = await modal.getByRole('img').getAttribute('src')
  await page.keyboard.press('ArrowRight')
  await expect(modal.getByRole('img')).not.toHaveAttribute('src', firstImage!)
  await page.keyboard.press('ArrowLeft')
  await expect(modal.getByRole('img')).toHaveAttribute('src', firstImage!)
  await page.keyboard.press('Escape')
  await expect(modal).toHaveCount(0)
  await page.reload()
  await expect(thumbnails).toHaveCount(2)
})

test('the photo viewer buttons navigate, download the original and close', async ({
  page,
  request
}) => {
  const uploaded = [png(0x10), png(0x20)]
  for (const photo of uploaded)
    expect((await uploadPhoto(request, photo)).status()).toBe(201)
  await login(page)
  await expect(thumbnailsBy(page)).toHaveCount(2)
  await thumbnailsBy(page).first().click()
  const modal = page.getByRole('dialog', { name: 'Wedding photo' })
  const photo = modal.getByRole('img')
  const previous = modal.getByRole('button', { name: 'Previous image' })
  const next = modal.getByRole('button', { name: 'Next image' })
  const firstSource = (await photo.getAttribute('src'))!
  await expect(previous).toHaveCount(0)
  await next.click()
  await expect(photo).not.toHaveAttribute('src', firstSource)
  await expect(next).toHaveCount(0)
  await previous.click()
  await expect(photo).toHaveAttribute('src', firstSource)

  const download = page.waitForEvent('download')
  await modal.getByRole('button', { name: 'Download image' }).click()
  const saved = await readFile(await (await download).path())
  // The original bytes, not a re-encoded copy.
  expect(uploaded.some((original) => original.equals(saved))).toBe(true)
  expect(Buffer.from(await (await request.get(firstSource)).body())).toEqual(
    saved
  )

  await modal.getByRole('button', { name: 'Close' }).click()
  await expect(modal).toHaveCount(0)
  await thumbnailsBy(page).first().click()
  await expect(modal).toBeVisible()
  // Clicking the dimmed backdrop, outside the photo, also closes it.
  await modal.click({ position: { x: 5, y: 5 } })
  await expect(modal).toHaveCount(0)
})

test('every guest sees photos from every guest, labelled by who uploaded them', async ({
  page,
  request
}) => {
  expect((await uploadPhoto(request, png(0x30), otherGuestId)).status()).toBe(
    201
  )
  expect((await uploadPhoto(request, png(0x40))).status()).toBe(201)
  await login(page)
  await expect(thumbnailsBy(page, 'secondtest')).toHaveCount(1)
  await expect(thumbnailsBy(page)).toHaveCount(1)
  const rows = (await (await request.get('/api/images')).json()).filter(
    (image: { guestId: string }) => fixtureGuests.includes(image.guestId)
  )
  expect(
    rows.map((image: { uploadedBy: string }) => image.uploadedBy).sort()
  ).toEqual(['SecondTest', 'WeddingTest'])
})

test('a guest uploads photos that are stored, shown in the gallery, and persist after reload', async ({
  page,
  request
}) => {
  await login(page)
  await page.locator('input[type=file]').setInputFiles([
    { name: 'first.png', mimeType: 'image/png', buffer: png(0x30) },
    { name: 'second.png', mimeType: 'image/png', buffer: png(0x40) }
  ])
  await expect(
    page.getByText('successfully uploaded 2 photos!', { exact: true })
  ).toBeVisible()
  const thumbnails = page.getByRole('img', {
    name: 'uploaded by weddingtest',
    exact: true
  })
  await expect(thumbnails).toHaveCount(2)
  await expect
    .poll(() =>
      thumbnails
        .first()
        .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)
    )
    .toBe(1)
  const saved = (await (await request.get('/api/images')).json()).filter(
    (image: { guestId: string }) => image.guestId === guestId
  )
  expect(saved).toHaveLength(2)
  for (const image of saved) {
    expect(image).toMatchObject({ guestId, uploadedBy: 'WeddingTest' })
    expect(image.key).toMatch(/^\/api\/photos\/[0-9a-f-]{36}\.png$/)
    const photo = await request.get(image.key)
    expect(photo.status()).toBe(200)
    expect(photo.headers()['content-type']).toBe('image/png')
    expect(photo.headers()['cache-control']).toContain('immutable')
  }
  await page.reload()
  await expect(thumbnails).toHaveCount(2)
})

test('files that are not photos are refused while the rest of the batch uploads', async ({
  page,
  request
}) => {
  await login(page)
  await page.locator('input[type=file]').setInputFiles([
    { name: 'photo.png', mimeType: 'image/png', buffer: png(0x50) },
    {
      name: 'drawing.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')
    }
  ])
  await expect(
    page.getByText('successfully uploaded 1 photo!', { exact: true })
  ).toBeVisible()
  await expect(
    page.getByText('1 photo could not be uploaded', { exact: true })
  ).toBeVisible()
  await expect(
    page.getByText(
      'drawing.svg: only jpg, png, gif, webp and heic photos are allowed'
    )
  ).toBeVisible()
  const saved = (await (await request.get('/api/images')).json()).filter(
    (image: { guestId: string }) => image.guestId === guestId
  )
  expect(saved).toHaveLength(1)
})

test('the upload button works from the keyboard', async ({ page }) => {
  await login(page)
  const upload = page.getByRole('button', { name: 'upload', exact: true })
  await page.keyboard.press('Tab')
  await expect(upload).toBeFocused()
  const chooser = page.waitForEvent('filechooser')
  await page.keyboard.press('Enter')
  await (
    await chooser
  ).setFiles({ name: 'photo.png', mimeType: 'image/png', buffer: png(0x50) })
  await expect(
    page.getByText('successfully uploaded 1 photo!', { exact: true })
  ).toBeVisible()
  await expect(thumbnailsBy(page)).toHaveCount(1)
})

test('a storage outage fails the upload visibly, records nothing, and a retry succeeds', async ({
  page
}) => {
  await login(page)
  await setService('storage', 'down')
  const photo = { name: 'photo.png', mimeType: 'image/png', buffer: png(0x60) }
  await page.locator('input[type=file]').setInputFiles(photo)
  await expect(
    page.getByText('1 photo could not be uploaded', { exact: true })
  ).toBeVisible()
  await expect(
    page.getByText('photo.png: failed to handle this photo, please try again')
  ).toBeVisible()
  await expect(page.getByText(/successfully uploaded/)).toHaveCount(0)
  expect(await savedRows()).toHaveLength(0)

  await setService('storage', 'up')
  await page.locator('input[type=file]').setInputFiles(photo)
  await expect(
    page.getByText('successfully uploaded 1 photo!', { exact: true })
  ).toBeVisible()
  await expect(thumbnailsBy(page)).toHaveCount(1)
  expect(await savedRows()).toHaveLength(1)
  await page.reload()
  await expect(thumbnailsBy(page)).toHaveCount(1)
})

test('a database outage shows a gallery error, fails health checks, and try again recovers', async ({
  page,
  request
}) => {
  expect((await uploadPhoto(request, png(0x70))).status()).toBe(201)
  await login(page)
  await expect(thumbnailsBy(page)).toHaveCount(1)

  await setService('database', 'down')
  expect((await request.get('/healthz')).status()).toBe(503)
  await page.reload()
  await expect(page.getByRole('alert')).toContainText('failed to load images')
  await expect(thumbnailsBy(page)).toHaveCount(0)

  await setService('database', 'up')
  await retryAfterOutage(
    () => page.getByRole('button', { name: 'try again' }).click(),
    () => expect(thumbnailsBy(page)).toHaveCount(1, { timeout: 2_000 })
  )
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect((await request.get('/healthz')).status()).toBe(200)
})

test('server routes reject invalid inputs, unknown guests and outside photo links', async ({
  request
}) => {
  for (const data of [{}, { forename: ' ' }, { forename: 42 }]) {
    expect((await request.post('/api/guest/validate', { data })).status()).toBe(
      400
    )
  }
  const notJson = await request.post('/api/guest/validate', {
    headers: { 'Content-Type': 'application/json' },
    data: 'not json'
  })
  expect(notJson.status()).toBe(400)
  const unknown = await request.post('/api/guest/validate', {
    data: { forename: 'UnknownWeddingTest' }
  })
  expect(unknown.status()).toBe(404)
  const crossSite = await request.post('/api/photos', {
    data: png(0x80),
    headers: {
      'Content-Type': 'image/png',
      'X-Guest-Id': guestId,
      'Sec-Fetch-Site': 'cross-site'
    }
  })
  expect(crossSite.status()).toBe(403)
  expect(
    (
      await uploadPhoto(
        request,
        png(0x80),
        '00000000-0000-4000-8000-000000000404'
      )
    ).status()
  ).toBe(401)
  // Gallery rows can no longer be created from arbitrary URLs.
  const outside = await request.post('/api/images', {
    data: { guestId, images: ['https://example.com/photo.jpg'] }
  })
  expect(outside.ok()).toBe(false)
  expect(
    (await (await request.get('/api/images')).json()).filter(
      (image: { guestId: string }) => image.guestId === guestId
    )
  ).toEqual([])
  expect(
    (await request.get(`/api/photos/${crypto.randomUUID()}.png`)).status()
  ).toBe(404)
})

test('healthz probes the database and every response carries the revision', async ({
  request
}) => {
  const health = await request.get('/healthz')
  expect(health.status()).toBe(200)
  expect(health.headers()['cache-control']).toBe('no-store')
  expect(health.headers()['x-wedding-picture-uploader-revision']).toBe(
    'development'
  )
  expect(await health.json()).toEqual({ ok: true, revision: 'development' })

  const home = await request.get('/')
  expect(home.headers()['x-wedding-picture-uploader-revision']).toBe(
    'development'
  )
})
