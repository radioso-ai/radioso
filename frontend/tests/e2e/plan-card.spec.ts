import { expect, test } from '@playwright/test'

import {
  baseAccountUsageSummary,
  baseBillingSummary,
  basePlanCatalog,
  installDashboardApiMocks,
  seedDashboardStorage,
  workspaceKey,
} from './dashboard-fixtures'

// The plan card only renders on enterprise builds (`editionController.canUseEnterpriseUsageLimits`,
// baked in at build time via `NEXT_PUBLIC_RADIOSO_EDITION`). PR CI builds the OSS edition and
// never exercises this file, matching how `operator-console.spec.ts` gates enterprise-only
// coverage. Run locally with `RADIOSO_EDITION=enterprise`.
test.skip(process.env.RADIOSO_EDITION !== 'enterprise', 'The plan card is generated only for enterprise frontend builds.');

test('plan card under 80% usage shows the plan, actions, and no banner', async ({ page }) => {
  const requestLog: string[] = []
  await seedDashboardStorage(page)
  await installDashboardApiMocks(page, {
    requestLog,
    accountUsageSummary: {
      ...baseAccountUsageSummary(),
      monthlyConversations: {
        periodStart: '2026-04-01',
        resetAt: '2026-05-01T00:00:00.000Z',
        used: 400,
        limit: 1000,
        credits: 0,
        capacity: 1000,
        grace: { limit: 100, borrowed: 0 },
        level: 'ok',
        byKind: { conversation: 380, copilot: 15, test_run: 5, pulse_report: 0, page_read: 0 },
      },
    },
    billingSummary: baseBillingSummary(),
    planCatalog: basePlanCatalog(),
  })

  await page.goto(`/w/${workspaceKey}/usage`)
  const planCard = page.getByTestId('plan-card')

  await expect(planCard.getByText('Satellite')).toBeVisible()
  await expect(planCard.getByRole('button', { name: 'Upgrade' })).toBeVisible()
  await expect(planCard.getByRole('button', { name: /Buy 300 more/ })).toBeVisible()
  await expect(planCard.getByText('Top-up conversations expire 12 months after purchase.')).toBeVisible()
  await expect(planCard.getByRole('button', { name: 'Manage billing' })).toBeVisible()
  await expect(planCard.getByRole('status')).toHaveCount(0)
  await expect
    .poll(() => requestLog.some((entry) => entry.startsWith('GET /ee/billing/me')))
    .toBe(true)
})

test('plan card at 80-99% usage shows a banner naming the largest kind, no buttons in it', async ({ page }) => {
  await seedDashboardStorage(page)
  await installDashboardApiMocks(page, {
    accountUsageSummary: {
      ...baseAccountUsageSummary(),
      monthlyConversations: {
        periodStart: '2026-04-01',
        resetAt: '2026-05-01T00:00:00.000Z',
        used: 850,
        limit: 1000,
        credits: 0,
        capacity: 1000,
        grace: { limit: 100, borrowed: 0 },
        level: 'nearing_limit',
        byKind: { conversation: 300, copilot: 50, test_run: 500, pulse_report: 0, page_read: 0 },
      },
    },
    billingSummary: baseBillingSummary(),
    planCatalog: basePlanCatalog(),
  })

  await page.goto(`/w/${workspaceKey}/usage`)
  const planCard = page.getByTestId('plan-card')
  const banner = planCard.getByRole('status')

  await expect(banner).toBeVisible()
  await expect(banner).toContainText('Test runs')
  await expect(banner.getByRole('button', { name: 'Upgrade' })).toHaveCount(0)
  await expect(banner.getByRole('button', { name: /Buy 300 more/ })).toHaveCount(0)
  await expect(planCard.getByRole('button', { name: 'Upgrade' })).toBeVisible()
  await expect(planCard.getByRole('button', { name: /Buy 300 more/ })).toBeVisible()
})

test('plan card at 100% usage shows a banner naming the grace allowance, carrying the Upgrade and Buy buttons', async ({ page }) => {
  await seedDashboardStorage(page)
  await installDashboardApiMocks(page, {
    accountUsageSummary: {
      ...baseAccountUsageSummary(),
      monthlyConversations: {
        periodStart: '2026-04-01',
        resetAt: '2026-05-01T00:00:00.000Z',
        used: 1000,
        limit: 1000,
        credits: 0,
        capacity: 1000,
        grace: { limit: 100, borrowed: 0 },
        level: 'limit_reached',
        byKind: { conversation: 900, copilot: 50, test_run: 50, pulse_report: 0, page_read: 0 },
      },
    },
    billingSummary: baseBillingSummary(),
    planCatalog: basePlanCatalog(),
  })

  await page.goto(`/w/${workspaceKey}/usage`)
  const planCard = page.getByTestId('plan-card')
  const banner = planCard.getByRole('status')

  await expect(banner).toBeVisible()
  await expect(banner).toContainText('up to 100 extra conversations')
  await expect(banner.getByRole('button', { name: 'Upgrade' })).toBeVisible()
  await expect(banner.getByRole('button', { name: /Buy 300 more/ })).toBeVisible()
})

test('plan card with grace exhausted shows a banner naming the reset date, carrying the Upgrade and Buy buttons', async ({ page }) => {
  await seedDashboardStorage(page)
  await installDashboardApiMocks(page, {
    accountUsageSummary: {
      ...baseAccountUsageSummary(),
      monthlyConversations: {
        periodStart: '2026-04-01',
        resetAt: '2026-05-01T00:00:00.000Z',
        used: 1100,
        limit: 1000,
        credits: 0,
        capacity: 1100,
        grace: { limit: 100, borrowed: 100 },
        level: 'grace_exhausted',
        byKind: { conversation: 1000, copilot: 50, test_run: 50, pulse_report: 0, page_read: 0 },
      },
    },
    billingSummary: baseBillingSummary(),
    planCatalog: basePlanCatalog(),
  })

  await page.goto(`/w/${workspaceKey}/usage`)
  const planCard = page.getByTestId('plan-card')
  const banner = planCard.getByRole('status')

  await expect(banner).toBeVisible()
  await expect(banner).toContainText('stopped answering visitors')
  await expect(banner.getByRole('button', { name: 'Upgrade' })).toBeVisible()
  await expect(banner.getByRole('button', { name: /Buy 300 more/ })).toBeVisible()
})

test('Manage billing is hidden without a Stripe customer', async ({ page }) => {
  await seedDashboardStorage(page)
  await installDashboardApiMocks(page, {
    accountUsageSummary: baseAccountUsageSummary(),
    billingSummary: { ...baseBillingSummary(), hasCustomer: false },
    planCatalog: basePlanCatalog(),
  })

  await page.goto(`/w/${workspaceKey}/usage`)
  const planCard = page.getByTestId('plan-card')

  await expect(planCard.getByText('Satellite')).toBeVisible()
  await expect(planCard.getByRole('button', { name: 'Manage billing' })).toHaveCount(0)
})

test('the Buy button is hidden on a plan ineligible for top-ups (comet, CFO-approved 2026-09-15)', async ({ page }) => {
  await seedDashboardStorage(page)
  await installDashboardApiMocks(page, {
    accountUsageSummary: baseAccountUsageSummary(),
    billingSummary: {
      ...baseBillingSummary(),
      planId: 'comet',
      planName: 'Comet',
      hasCustomer: false,
      upgradePlanId: 'satellite',
      topUpAvailable: false,
    },
    planCatalog: basePlanCatalog(),
  })

  await page.goto(`/w/${workspaceKey}/usage`)
  const planCard = page.getByTestId('plan-card')

  await expect(planCard.getByText('Comet')).toBeVisible()
  await expect(planCard.getByRole('button', { name: 'Upgrade' })).toBeVisible()
  await expect(planCard.getByRole('button', { name: /Buy 300 more/ })).toHaveCount(0)
})

test('the plan at the self-serve ceiling shows no Upgrade button', async ({ page }) => {
  await seedDashboardStorage(page)
  await installDashboardApiMocks(page, {
    accountUsageSummary: baseAccountUsageSummary(),
    billingSummary: { ...baseBillingSummary(), planId: 'planet', planName: 'Planet', upgradePlanId: null },
    planCatalog: basePlanCatalog(),
  })

  await page.goto(`/w/${workspaceKey}/usage`)
  const planCard = page.getByTestId('plan-card')

  await expect(planCard.getByText('Planet')).toBeVisible()
  await expect(planCard.getByRole('button', { name: 'Upgrade' })).toHaveCount(0)
  await expect(planCard.getByRole('button', { name: /Buy 300 more/ })).toBeVisible()
})

test('Upgrade opens the billing portal for an active subscriber', async ({ page }) => {
  const billingRequests: Array<{ method: 'GET' | 'POST'; path: string; body?: unknown }> = []
  await seedDashboardStorage(page)
  await installDashboardApiMocks(page, {
    billingRequests,
    accountUsageSummary: baseAccountUsageSummary(),
    billingSummary: baseBillingSummary(),
    planCatalog: basePlanCatalog(),
    billingPortalUrl: `/w/${workspaceKey}/usage?portalTarget=1`,
  })

  await page.goto(`/w/${workspaceKey}/usage`)
  const planCard = page.getByTestId('plan-card')
  await planCard.getByRole('button', { name: 'Upgrade' }).click()

  await expect(page).toHaveURL(new RegExp(`/w/${workspaceKey}/usage\\?portalTarget=1`))
  await expect
    .poll(() => billingRequests.find((entry) => entry.path === '/ee/billing/portal'))
    .toEqual({
      method: 'POST',
      path: '/ee/billing/portal',
      body: { returnPath: `/w/${workspaceKey}/account` },
    })
})

test('Upgrade starts checkout when the account has no active subscription', async ({ page }) => {
  const billingRequests: Array<{ method: 'GET' | 'POST'; path: string; body?: unknown }> = []
  await seedDashboardStorage(page)
  await installDashboardApiMocks(page, {
    billingRequests,
    accountUsageSummary: baseAccountUsageSummary(),
    billingSummary: { ...baseBillingSummary(), status: 'canceled' },
    planCatalog: basePlanCatalog(),
    billingCheckoutUrl: `/w/${workspaceKey}/usage?checkoutTarget=1`,
  })

  await page.goto(`/w/${workspaceKey}/usage`)
  const planCard = page.getByTestId('plan-card')
  await planCard.getByRole('button', { name: 'Upgrade' }).click()

  await expect(page).toHaveURL(new RegExp(`/w/${workspaceKey}/usage\\?checkoutTarget=1`))
  await expect
    .poll(() => billingRequests.find((entry) => entry.path === '/ee/billing/checkout'))
    .toEqual({
      method: 'POST',
      path: '/ee/billing/checkout',
      body: { plan: 'planet', interval: 'month', returnPath: `/w/${workspaceKey}/account` },
    })
})

test('Buy posts a top-up pack and navigates to the returned URL', async ({ page }) => {
  const billingRequests: Array<{ method: 'GET' | 'POST'; path: string; body?: unknown }> = []
  await seedDashboardStorage(page)
  await installDashboardApiMocks(page, {
    billingRequests,
    accountUsageSummary: baseAccountUsageSummary(),
    billingSummary: baseBillingSummary(),
    planCatalog: basePlanCatalog(),
    billingCheckoutUrl: `/w/${workspaceKey}/usage?checkoutTarget=pack`,
  })

  await page.goto(`/w/${workspaceKey}/usage`)
  const planCard = page.getByTestId('plan-card')
  await planCard.getByRole('button', { name: /Buy 300 more/ }).click()

  await expect(page).toHaveURL(new RegExp(`/w/${workspaceKey}/usage\\?checkoutTarget=pack`))
  await expect
    .poll(() => billingRequests.find((entry) => entry.path === '/ee/billing/checkout'))
    .toEqual({
      method: 'POST',
      path: '/ee/billing/checkout',
      body: { pack: true, returnPath: `/w/${workspaceKey}/account` },
    })
})

test('Manage billing posts the return path and navigates to the portal URL', async ({ page }) => {
  const billingRequests: Array<{ method: 'GET' | 'POST'; path: string; body?: unknown }> = []
  await seedDashboardStorage(page)
  await installDashboardApiMocks(page, {
    billingRequests,
    accountUsageSummary: baseAccountUsageSummary(),
    billingSummary: baseBillingSummary(),
    planCatalog: basePlanCatalog(),
    billingPortalUrl: `/w/${workspaceKey}/usage?portalTarget=1`,
  })

  await page.goto(`/w/${workspaceKey}/usage`)
  const planCard = page.getByTestId('plan-card')
  await planCard.getByRole('button', { name: 'Manage billing' }).click()

  await expect(page).toHaveURL(new RegExp(`/w/${workspaceKey}/usage\\?portalTarget=1`))
  await expect
    .poll(() => billingRequests.find((entry) => entry.path === '/ee/billing/portal'))
    .toEqual({
      method: 'POST',
      path: '/ee/billing/portal',
      body: { returnPath: `/w/${workspaceKey}/account` },
    })
})

test('returning with ?billing=success refetches billing state and clears the query param', async ({ page }) => {
  const requestLog: string[] = []
  await seedDashboardStorage(page)
  await installDashboardApiMocks(page, {
    requestLog,
    accountUsageSummary: baseAccountUsageSummary(),
    billingSummary: baseBillingSummary(),
    planCatalog: basePlanCatalog(),
  })

  await page.goto(`/w/${workspaceKey}/usage?billing=success`)
  const planCard = page.getByTestId('plan-card')
  await expect(planCard.getByText('Satellite')).toBeVisible()

  // The `/usage` segment redirects client-side to the account page's usage tab
  // (`?tab=usage`), so `billing` is the only query param the plan card should strip.
  await expect(page).toHaveURL(new RegExp(`/w/${workspaceKey}/account\\?tab=usage$`))
  await expect
    .poll(() => requestLog.filter((entry) => entry.startsWith('GET /ee/billing/me')).length)
    .toBeGreaterThan(1)
})

test('toggling auto top-up on sends enabled and the selected pack count', async ({ page }) => {
  const billingRequests: Array<{ method: 'GET' | 'POST' | 'PUT'; path: string; body?: unknown }> = []
  await seedDashboardStorage(page)
  await installDashboardApiMocks(page, {
    billingRequests,
    accountUsageSummary: baseAccountUsageSummary(),
    billingSummary: baseBillingSummary(),
    planCatalog: basePlanCatalog(),
  })

  await page.goto(`/w/${workspaceKey}/usage`)
  const planCard = page.getByTestId('plan-card')
  await planCard.getByRole('switch', { name: 'Auto top-up' }).click()

  await expect
    .poll(() => billingRequests.find((entry) => entry.path === '/ee/billing/auto-top-up'))
    .toEqual({
      method: 'PUT',
      path: '/ee/billing/auto-top-up',
      body: { enabled: true, maxPacksPerMonth: 3 },
    })
  await expect(planCard.getByRole('switch', { name: 'Auto top-up' })).toBeChecked()

  await planCard.getByRole('combobox', { name: 'Times a month' }).click()
  await page.getByRole('option', { name: '5', exact: true }).click()

  await expect
    .poll(() => billingRequests.filter((entry) => entry.path === '/ee/billing/auto-top-up').length)
    .toBeGreaterThan(1)
  const last = billingRequests.filter((entry) => entry.path === '/ee/billing/auto-top-up').pop()
  expect(last).toEqual({
    method: 'PUT',
    path: '/ee/billing/auto-top-up',
    body: { enabled: true, maxPacksPerMonth: 5 },
  })
})

test('shows the disabled-after-failure line when auto top-up was turned off by a payment failure', async ({ page }) => {
  await seedDashboardStorage(page)
  await installDashboardApiMocks(page, {
    accountUsageSummary: baseAccountUsageSummary(),
    billingSummary: {
      ...baseBillingSummary(),
      autoTopUp: {
        ...baseBillingSummary().autoTopUp,
        enabled: false,
        disabledReason: 'payment_failed' as const,
        disabledAt: '2026-04-15T00:00:00.000Z',
      },
    },
    planCatalog: basePlanCatalog(),
  })

  await page.goto(`/w/${workspaceKey}/usage`)
  const planCard = page.getByTestId('plan-card')
  await expect(planCard.getByText(/Turned off after a payment failed on/)).toBeVisible()
  await expect(planCard.getByRole('switch', { name: 'Auto top-up' })).not.toBeChecked()
})

test("an operator sees the prepaid voice minutes left and this month's calls, and buys voice minutes through checkout", async ({ page }) => {
  const billingRequests: Array<{ method: 'GET' | 'POST'; path: string; body?: unknown }> = []
  await seedDashboardStorage(page)
  await installDashboardApiMocks(page, {
    billingRequests,
    accountUsageSummary: {
      ...baseAccountUsageSummary(),
      // 12:34 of calls this month, 2:00 of them on Radioso's voice account; 24:59 prepaid left.
      monthlyVoice: { periodStart: '2026-04-01', resetAt: '2026-05-01T00:00:00.000Z', seconds: 754, platformSeconds: 120, balanceSeconds: 1499 },
    },
    billingSummary: baseBillingSummary(),
    planCatalog: basePlanCatalog(),
    billingCheckoutUrl: `/w/${workspaceKey}/usage?checkoutTarget=voice`,
  })

  await page.goto(`/w/${workspaceKey}/usage`)

  const callMinutes = page.locator('[data-slot="card"]', { has: page.getByText('Voice minutes', { exact: true }) })
  await expect(callMinutes).toContainText('13')
  await expect(callMinutes).toContainText("Call minutes this month, 2 on Radioso's voice account.")
  const voiceMinutes = page.getByTestId('voice-minutes-card')
  await expect(voiceMinutes).toContainText('24')
  await expect(voiceMinutes).toContainText('minutes left')
  await expect(voiceMinutes).toContainText('250 minutes for €50')
  await expect(page.getByTestId('plan-card').getByText(/Voice/)).toHaveCount(0)

  await voiceMinutes.getByRole('button', { name: 'Buy voice minutes' }).click()

  await expect(page).toHaveURL(new RegExp(`/w/${workspaceKey}/usage\\?checkoutTarget=voice`))
  await expect
    .poll(() => billingRequests.find((entry) => entry.path === '/ee/billing/checkout'))
    .toEqual({
      method: 'POST',
      path: '/ee/billing/checkout',
      body: { pack: 'voice_minutes', returnPath: `/w/${workspaceKey}/account` },
    })
})

test('voice auto top-up switches on by itself, leaving conversation auto top-up off', async ({ page }) => {
  const billingRequests: Array<{ method: 'GET' | 'POST' | 'PUT'; path: string; body?: unknown }> = []
  await seedDashboardStorage(page)
  await installDashboardApiMocks(page, {
    billingRequests,
    accountUsageSummary: baseAccountUsageSummary(),
    billingSummary: baseBillingSummary(),
    planCatalog: basePlanCatalog(),
  })

  await page.goto(`/w/${workspaceKey}/usage`)
  const voiceMinutes = page.getByTestId('voice-minutes-card')
  await voiceMinutes.getByRole('switch', { name: 'Voice auto top-up' }).click()

  await expect
    .poll(() => billingRequests.find((entry) => entry.path === '/ee/billing/auto-top-up'))
    .toEqual({
      method: 'PUT',
      path: '/ee/billing/auto-top-up',
      body: { pack: 'voice_minutes', enabled: true, maxPacksPerMonth: 3 },
    })
  await expect(voiceMinutes.getByRole('switch', { name: 'Voice auto top-up' })).toBeChecked()
  await expect(page.getByTestId('plan-card').getByRole('switch', { name: 'Auto top-up', exact: true })).not.toBeChecked()
})

test("a stack that sells no voice minutes shows this month's call minutes on the workspace's own key, and nothing to buy or top up", async ({ page }) => {
  const catalog = basePlanCatalog()
  await seedDashboardStorage(page)
  await installDashboardApiMocks(page, {
    accountUsageSummary: {
      ...baseAccountUsageSummary(),
      // 12 minutes 34 seconds of calls, all on the workspace's own voice key.
      monthlyVoice: { periodStart: '2026-04-01', resetAt: '2026-05-01T00:00:00.000Z', seconds: 754, platformSeconds: 0, balanceSeconds: 0 },
    },
    billingSummary: {
      ...baseBillingSummary(),
      voiceMinutes: { available: false, autoTopUp: { ...baseBillingSummary().voiceMinutes.autoTopUp, available: false } },
    },
    // The pack left out, the way a stack that sells none publishes its catalog.
    planCatalog: { ...catalog, voiceMinutes: undefined, plans: catalog.plans.map((plan) => ({ ...plan, voiceMinutes: false })) },
  })

  await page.goto(`/w/${workspaceKey}/usage`)

  const callMinutes = page.locator('[data-slot="card"]', { has: page.getByText('Voice minutes', { exact: true }) })
  await expect(callMinutes).toContainText('13')
  await expect(callMinutes).toContainText('Call minutes this month.')
  await expect(page.getByTestId('plan-card')).toBeVisible()
  await expect(page.getByTestId('voice-minutes-card')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Buy voice minutes' })).toHaveCount(0)
  await expect(page.getByRole('switch', { name: 'Voice auto top-up' })).toHaveCount(0)
})

test('the free plan shows no voice minutes card before any call or purchase', async ({ page }) => {
  await seedDashboardStorage(page)
  await installDashboardApiMocks(page, {
    accountUsageSummary: baseAccountUsageSummary(),
    billingSummary: {
      ...baseBillingSummary(),
      planId: 'comet',
      planName: 'Comet',
      topUpAvailable: false,
      voiceMinutes: { available: false, autoTopUp: { ...baseBillingSummary().voiceMinutes.autoTopUp, available: false } },
    },
    planCatalog: basePlanCatalog(),
  })

  await page.goto(`/w/${workspaceKey}/usage`)

  await expect(page.getByTestId('plan-card')).toBeVisible()
  await expect(page.getByTestId('voice-minutes-card')).toHaveCount(0)
})
