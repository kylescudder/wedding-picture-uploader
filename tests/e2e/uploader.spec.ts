import {
  expect,
  test,
  type APIRequestContext,
  type Page
} from '@playwright/test'
import postgres from 'postgres'

const sql = postgres(process.env.TEST_DATABASE_URL!, {
  max: 1,
  connect_timeout: 2,
  onnotice: () => {}
})
const guestId = '00000000-0000-4000-8000-000000000101'

test.beforeAll(async () => {
  await sql`INSERT INTO guest (id, forename) VALUES (${guestId}, 'WeddingTest')
    ON CONFLICT (id) DO UPDATE SET forename = EXCLUDED.forename`
})

test.beforeEach(async () => {
  await sql`DELETE FROM "guest-image" WHERE "guestId" = ${guestId}`
})

test.afterAll(async () => {
  await sql`DELETE FROM guest WHERE id = ${guestId}`
  await sql.end()
})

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

test('guest login trims names, ignores case, and survives a reload', async ({
  page
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await login(page, '  wEdDiNgTeSt  ')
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

test('a failed upload is visible and does not report success', async ({
  page
}) => {
  await page.route('**/api/photos', (route) =>
    route.fulfill({
      status: 500,
      json: { error: 'failed to handle this photo, please try again' }
    })
  )
  await login(page)
  await page.locator('input[type=file]').setInputFiles({
    name: 'photo.png',
    mimeType: 'image/png',
    buffer: png(0x60)
  })
  await expect(
    page.getByText('1 photo could not be uploaded', { exact: true })
  ).toBeVisible()
  await expect(page.getByText(/successfully uploaded/)).toHaveCount(0)
  await page.reload()
  await expect(
    page.getByRole('img', { name: 'uploaded by weddingtest', exact: true })
  ).toHaveCount(0)
})

test('gallery failures offer a retry which loads saved photos', async ({
  page,
  request
}) => {
  expect((await uploadPhoto(request, png(0x70))).status()).toBe(201)
  await page.route('**/api/images', (route) =>
    route.fulfill({ status: 500, json: { error: 'Failed to fetch images' } })
  )
  await login(page)
  await expect(page.getByRole('alert')).toContainText('failed to load images')
  await page.unroute('**/api/images')
  await page.getByRole('button', { name: 'try again' }).click()
  await expect(
    page.getByRole('img', { name: 'uploaded by weddingtest', exact: true })
  ).toHaveCount(1)
})

test('server routes reject invalid inputs, unknown guests and outside photo links', async ({
  request
}) => {
  for (const data of [{}, { forename: ' ' }, { forename: 42 }]) {
    expect((await request.post('/api/guest/validate', { data })).status()).toBe(
      400
    )
  }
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
