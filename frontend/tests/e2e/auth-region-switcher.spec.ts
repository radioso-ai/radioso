import { expect, test, type Page } from '@playwright/test'

// The other region is a separate deployment on its own origin; the browser
// never reaches it here, the route below answers in its place.
const OTHER_REGION_ORIGIN = 'https://app-us.example.test'

type Region = { label: string; appUrl: string; flag?: string }

const installSignedOutMocks = async (
  page: Page,
  regions: Region[],
  runtimeConfig: { delayMs?: number; status?: number } = {},
) => {
  await page.route('**/runtime-config', async (route) => {
    if (runtimeConfig.delayMs) await new Promise((resolve) => setTimeout(resolve, runtimeConfig.delayMs))
    await route.fulfill(
      runtimeConfig.status
        ? { status: runtimeConfig.status, body: '' }
        : { json: { mcpUrl: '', operatorMcpUrl: '', publicApiUrl: '', regions } },
    )
  })
  await page.route('**/backend/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/backend\/api\/v1/, '')
    if (path === '/auth/session') {
      await route.fulfill({ status: 401, json: { error: { code: 'unauthenticated', message: 'No session' } } })
      return
    }
    if (path === '/auth/registration') {
      await route.fulfill({ json: { available: true } })
      return
    }
    if (path === '/ee/auth/google/status') {
      await route.fulfill({ json: { enabled: false } })
      return
    }
    await route.fulfill({ status: 204, body: '' })
  })
  await page.route(`${OTHER_REGION_ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Other region</title><h1>Other region</h1>' }),
  )
}

const twoRegions = (thisOrigin: string) => [
  { label: 'EU', flag: 'eu', appUrl: thisOrigin },
  { label: 'US', flag: 'us', appUrl: OTHER_REGION_ORIGIN },
]

test.describe('sign-in region switcher', () => {
  test('opens the other region’s sign-in page from the login screen', async ({ page, baseURL }) => {
    await installSignedOutMocks(page, twoRegions(new URL(baseURL!).origin))
    await page.goto('/login')

    const regions = page.getByRole('group', { name: 'Data region' })
    await expect(regions.getByRole('button', { name: 'EU' })).toHaveAttribute('aria-pressed', 'true')

    await regions.getByRole('button', { name: 'US' }).click()

    await expect(page).toHaveURL(`${OTHER_REGION_ORIGIN}/login`)
    await expect(page.getByRole('heading', { name: 'Other region' })).toBeVisible()
  })

  test('opens the other region’s signup page from the signup screen', async ({ page, baseURL }) => {
    await installSignedOutMocks(page, twoRegions(new URL(baseURL!).origin))
    await page.goto('/signup')

    await page.getByRole('group', { name: 'Data region' }).getByRole('button', { name: 'US' }).click()

    await expect(page).toHaveURL(`${OTHER_REGION_ORIGIN}/signup`)
  })

  test('offers no region when the page returns to a flow this region started', async ({ page, baseURL }) => {
    await installSignedOutMocks(page, twoRegions(new URL(baseURL!).origin))
    await page.goto('/login?returnTo=%2Foauth%2Foperator-mcp%2Fconsent%3Ftransaction%3Dabc')

    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    await expect(page.getByRole('group', { name: 'Data region' })).toHaveCount(0)
  })

  test('offers the region on the root sign-in page', async ({ page, baseURL }) => {
    await installSignedOutMocks(page, twoRegions(new URL(baseURL!).origin))
    await page.goto('/')

    await page.getByRole('group', { name: 'Data region' }).getByRole('button', { name: 'US' }).click()

    await expect(page).toHaveURL(`${OTHER_REGION_ORIGIN}/login`)
  })

  test('offers no region on a signed-out link into one of this region’s workspaces', async ({ page, baseURL }) => {
    await installSignedOutMocks(page, twoRegions(new URL(baseURL!).origin))
    await page.goto('/w/workspace-key/agents')

    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    await expect(page.getByRole('group', { name: 'Data region' })).toHaveCount(0)
  })

  // The switch leads the card, so a late one would push the form down under
  // the visitor's pointer. The card waits for the regions instead.
  test('shows the form only once the region switch is in place', async ({ page, baseURL }) => {
    await installSignedOutMocks(page, twoRegions(new URL(baseURL!).origin), { delayMs: 800 })
    await page.goto('/login')

    await expect(page.getByLabel('Email')).toBeVisible()
    // Read once, without retrying: the switch has to be there as the form appears.
    expect(await page.getByRole('group', { name: 'Data region' }).count()).toBe(1)
  })

  test('shows the form without a switch when the regions cannot be read', async ({ page }) => {
    await installSignedOutMocks(page, [], { status: 500 })
    await page.goto('/login')

    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    await expect(page.getByRole('group', { name: 'Data region' })).toHaveCount(0)
  })

  test('offers no region on a single-region deployment', async ({ page }) => {
    await installSignedOutMocks(page, [])
    await page.goto('/login')

    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    await expect(page.getByRole('group', { name: 'Data region' })).toHaveCount(0)
  })
})
