'use client'

import { useCallback, useEffect, useState } from 'react'
import { Link2 } from 'lucide-react'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { nativeSelectClassName } from '@/components/dashboard/settings/api-access-dialogs'
import { Button } from '@/components/ui/button'
import { CopyValueField } from '@/components/ui/copy-value-field'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import {
  audiencePulseSharesApi,
  type AudiencePulseShareExpiryDays,
  type AudiencePulseShareSummary,
} from '@/lib/api-audience-pulse-shares'
import { getApiErrorCode, getApiErrorStatus } from '@/lib/api-error'
import {
  buildShareUrl,
  DEFAULT_SHARE_EXPIRY_DAYS,
  formatViews,
  SHARE_EXPIRY_OPTIONS,
} from '@/lib/audience-pulse-share'

import { formatDayMonth } from './pulse-dates'

const createErrorMessage = (error: unknown): string => {
  const code = getApiErrorCode(error)
  if (code === 'AUDIENCE_PULSE_SHARE_LIMIT_REACHED') return 'Too many active links. Revoke one first.'
  if (code === 'AUDIENCE_PULSE_SHARE_REPORT_OUTDATED') return 'Refresh the report, then share it.'
  if (getApiErrorStatus(error) === 429) return 'Too many links created. Try again later.'
  return 'Couldn’t create the link. Try again.'
}

function ShareRow({ share, onRevoke }: { share: AudiencePulseShareSummary; onRevoke: () => void }) {
  return (
    <li className="flex items-center justify-between gap-3 py-2.5" data-testid="audience-pulse-share-row">
      <div className="min-w-0 text-sm">
        <p className="font-medium text-foreground">…{share.tokenHint}</p>
        <p className="text-xs text-muted-foreground">
          Created {formatDayMonth(share.createdAt)} · Expires {formatDayMonth(share.expiresAt)} · {formatViews(share.viewCount)}
          {share.lastViewedAt ? ` · last viewed ${formatDayMonth(share.lastViewedAt)}` : ''}
        </p>
      </div>
      <Button type="button" variant="ghost" size="sm" onClick={onRevoke} aria-label={`Revoke link ending ${share.tokenHint}`}>
        Revoke
      </Button>
    </li>
  )
}

/** Creates, lists and revokes the public links to the saved report. A new link's token is shown once. */
export function ShareDialog({
  open,
  onOpenChange,
  reportHasSummary,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  reportHasSummary: boolean
}) {
  const [shares, setShares] = useState<AudiencePulseShareSummary[] | null>(null)
  const [expiresInDays, setExpiresInDays] = useState<AudiencePulseShareExpiryDays>(DEFAULT_SHARE_EXPIRY_DAYS)
  const [creating, setCreating] = useState(false)
  const [created, setCreated] = useState<{ url: string; summaryIncluded: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [revoking, setRevoking] = useState<AudiencePulseShareSummary | null>(null)
  const [isRevoking, setIsRevoking] = useState(false)

  const loadShares = useCallback(async () => {
    try {
      setShares(await audiencePulseSharesApi.list())
    } catch {
      setError('Couldn’t load your links.')
    }
  }, [])

  useEffect(() => {
    if (!open) return
    let current = true
    audiencePulseSharesApi.list()
      .then((loaded) => { if (current) setShares(loaded) })
      .catch(() => { if (current) setError('Couldn’t load your links.') })
    return () => { current = false }
  }, [open])

  const close = (next: boolean) => {
    if (!next) {
      // The token lives only in this state; closing the dialog is the last place it can be read.
      setCreated(null)
      setError(null)
    }
    onOpenChange(next)
  }

  const create = async () => {
    setCreating(true)
    setError(null)
    try {
      const result = await audiencePulseSharesApi.create({ expiresInDays })
      setCreated({ url: buildShareUrl(window.location.origin, result.token), summaryIncluded: result.share.summaryIncluded })
      await loadShares()
    } catch (caught) {
      setError(createErrorMessage(caught))
    } finally {
      setCreating(false)
    }
  }

  const revoke = async () => {
    if (!revoking) return
    setIsRevoking(true)
    try {
      await audiencePulseSharesApi.revoke(revoking.id)
      setRevoking(null)
      await loadShares()
    } catch {
      setError('Couldn’t revoke the link. Try again.')
      setRevoking(null)
    } finally {
      setIsRevoking(false)
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={close}>
        <DialogContent className="sm:max-w-lg [&>*]:min-w-0">
          <DialogHeader>
            <DialogTitle>Share this report</DialogTitle>
            <DialogDescription>
              Anyone with the link sees this report&apos;s figures and topic names. No visitor messages.
            </DialogDescription>
          </DialogHeader>

          <div className="flex items-end gap-3">
            <div className="min-w-0 flex-1 space-y-1.5">
              <Label htmlFor="audience-pulse-share-expiry">Link expires after</Label>
              <select
                id="audience-pulse-share-expiry"
                className={nativeSelectClassName}
                value={expiresInDays}
                disabled={creating}
                onChange={(event) => setExpiresInDays(Number(event.target.value) as AudiencePulseShareExpiryDays)}
              >
                {SHARE_EXPIRY_OPTIONS.map((days) => <option key={days} value={days}>{days} days</option>)}
              </select>
            </div>
            <Button type="button" onClick={() => { void create() }} disabled={creating}>
              {creating ? <Spinner className="mr-2 h-4 w-4" aria-hidden /> : <Link2 className="mr-2 h-4 w-4" aria-hidden />}
              Create link
            </Button>
          </div>

          {created ? (
            <div className="space-y-2" data-testid="audience-pulse-share-created">
              <CopyValueField value={created.url} ariaLabel="Copy link" />
              <p className="text-xs text-muted-foreground">Copy it now. The full link isn&apos;t shown again.</p>
              {reportHasSummary && !created.summaryIncluded ? (
                <p className="text-xs text-muted-foreground">The written summary was left out of this link.</p>
              ) : null}
            </div>
          ) : null}

          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}

          {shares && shares.length > 0 ? (
            <div className="space-y-1">
              <h3 className="text-sm font-medium text-foreground">Active links</h3>
              <ul className="divide-y divide-border">
                {shares.map((share) => <ShareRow key={share.id} share={share} onRevoke={() => setRevoking(share)} />)}
              </ul>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      <AlertDialog open={revoking !== null} onOpenChange={(next) => { if (!next) setRevoking(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke this link?</AlertDialogTitle>
            <AlertDialogDescription>Anyone using it will see that it has been turned off.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isRevoking}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={isRevoking}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(event) => {
                event.preventDefault()
                void revoke()
              }}
            >
              {isRevoking ? <Spinner className="mr-2 h-4 w-4" /> : null}
              Revoke
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
