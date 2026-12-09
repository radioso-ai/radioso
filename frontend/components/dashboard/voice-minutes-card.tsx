'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  enterpriseBillingApi,
  plansApi,
  type AccountUsageSummary,
  type EnterpriseBillingSummary,
  type PlanCatalogResponse,
} from '@/lib/api'
import { getApiErrorMessage } from '@/lib/api-error'
import { formatPlanPriceCents, formatResetDate, voiceBalanceMinutes, voiceMinutesUsed } from '@/lib/plan-card-usage'

type MonthlyVoice = NonNullable<AccountUsageSummary['monthlyVoice']>
type VoiceMinutes = EnterpriseBillingSummary['voiceMinutes']

const numberFormatter = new Intl.NumberFormat()

/**
 * Prepaid voice minutes for calls on Radioso's voice account: the balance, the month's call
 * minutes, a pack to buy, and voice auto top-up. Shown while the plan sells voice minutes, the
 * balance holds some, or calls ran this month.
 */
export function VoiceMinutesCard({ monthlyVoice }: { monthlyVoice: MonthlyVoice }) {
  const pathname = usePathname()
  const [voice, setVoice] = useState<VoiceMinutes | null>(null)
  const [plans, setPlans] = useState<PlanCatalogResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [buying, setBuying] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let active = true
    const load = async () => {
      try {
        const [summary, catalog] = await Promise.all([enterpriseBillingApi.getSummary(), plansApi.getCatalog()])
        if (!active) return
        setVoice(summary.configured ? summary.voiceMinutes : null)
        setPlans(catalog)
      } catch (nextError) {
        if (active) setError(getApiErrorMessage(nextError, 'Failed to load billing.'))
      }
    }
    void load()
    return () => {
      active = false
    }
  }, [])

  const used = voiceMinutesUsed(monthlyVoice)
  const sells = voice?.available === true && plans !== null
  if (!sells && monthlyVoice.balanceSeconds === 0 && !used) {
    return null
  }

  const buy = async () => {
    setBuying(true)
    setError(null)
    try {
      const { url } = await enterpriseBillingApi.createCheckout({ pack: 'voice_minutes', returnPath: pathname })
      window.location.assign(url)
    } catch (nextError) {
      setError(getApiErrorMessage(nextError, 'Failed to start checkout.'))
      setBuying(false)
    }
  }

  const updateAutoTopUp = async (patch: Partial<{ enabled: boolean; maxPacksPerMonth: number }>) => {
    if (!voice?.autoTopUp.available) return
    setSaving(true)
    setError(null)
    try {
      const { autoTopUp } = await enterpriseBillingApi.setAutoTopUp({
        pack: 'voice_minutes',
        enabled: voice.autoTopUp.enabled,
        maxPacksPerMonth: voice.autoTopUp.maxPacksPerMonth,
        ...patch,
      })
      setVoice((current) => (current ? { ...current, autoTopUp } : current))
    } catch (nextError) {
      setError(getApiErrorMessage(nextError, 'Failed to update voice auto top-up.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card data-testid="voice-minutes-card">
      <CardHeader>
        <CardTitle>Voice minutes</CardTitle>
        <CardDescription>Prepaid for calls on Radioso&apos;s voice account.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div className="text-3xl font-semibold tracking-normal text-foreground">
            {numberFormatter.format(voiceBalanceMinutes(monthlyVoice.balanceSeconds))}
          </div>
          <div className="text-sm text-muted-foreground">minutes left</div>
        </div>
        {used ? (
          <p className="text-sm text-muted-foreground">
            {numberFormatter.format(used.minutes)} call minutes this month, {numberFormatter.format(used.platformMinutes)} on Radioso&apos;s account.
          </p>
        ) : null}
        {sells && plans ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={() => void buy()} disabled={buying}>
              Buy voice minutes
            </Button>
            <span className="text-sm text-muted-foreground">
              {numberFormatter.format(plans.voiceMinutes.packMinutes)} minutes for{' '}
              {formatPlanPriceCents(plans.voiceMinutes.packPriceCents, plans.currency)}
            </span>
          </div>
        ) : null}
        {sells && plans && voice?.autoTopUp.available ? (
          <div className="space-y-2 border-t pt-4">
            <div className="flex items-center gap-2">
              <Switch
                checked={voice.autoTopUp.enabled}
                onCheckedChange={(checked) => void updateAutoTopUp({ enabled: checked })}
                disabled={saving}
                aria-label="Voice auto top-up"
              />
              <span className="text-sm font-medium">Voice auto top-up</span>
            </div>
            <p className="text-sm text-muted-foreground">
              Buy {numberFormatter.format(plans.voiceMinutes.packMinutes)} minutes when the balance runs low, up to{' '}
              <Select
                value={String(voice.autoTopUp.maxPacksPerMonth)}
                onValueChange={(value) => void updateAutoTopUp({ maxPacksPerMonth: Number(value) })}
                disabled={saving}
              >
                <SelectTrigger size="sm" aria-label="Voice packs a month" className="inline-flex h-7 w-auto px-2 py-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Array.from({ length: voice.autoTopUp.maxPacksPerMonthLimit }, (_, index) => index + 1).map((count) => (
                    <SelectItem key={count} value={String(count)}>
                      {count}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>{' '}
              times a month.
            </p>
            {voice.autoTopUp.disabledReason === 'payment_failed' && voice.autoTopUp.disabledAt ? (
              <p className="text-sm text-muted-foreground">
                Turned off after a payment failed on {formatResetDate(voice.autoTopUp.disabledAt)}.
              </p>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}
