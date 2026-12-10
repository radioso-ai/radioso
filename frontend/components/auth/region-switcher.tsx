'use client'

import { SegmentedControl } from '@/components/ui/segmented-control'
import { useDashboardOrigin, useRuntimeConfig } from '@/hooks/use-runtime-config'
import { regionSignInUrl, resolveRegionChoice, type RegionSignInPath } from '@/lib/cloud-regions'
import { RegionFlag } from './region-flag'

// Accounts live in one region, so picking another opens that region's own page
// rather than changing anything on this one. It leads the card because a wrong
// region is the first thing to fix: no credentials work until it is right.
export function RegionSwitcher({ path }: { path: RegionSignInPath }) {
  const { regions } = useRuntimeConfig()
  const choice = resolveRegionChoice(regions, useDashboardOrigin())
  if (!choice) return null

  return (
    <div className="space-y-2 border-b pb-4">
      <p aria-hidden className="text-sm leading-none font-medium">Data region</p>
      <SegmentedControl
        fullWidth
        aria-label="Data region"
        value={choice.current.appUrl}
        options={choice.regions.map((region) => ({
          value: region.appUrl,
          label: (
            <span className="inline-flex items-center justify-center gap-2">
              <RegionFlag flag={region.flag} />
              {region.label}
            </span>
          ),
        }))}
        onValueChange={(appUrl) => {
          const region = choice.regions.find((candidate) => candidate.appUrl === appUrl)
          if (region && region !== choice.current) window.location.assign(regionSignInUrl(region, path))
        }}
      />
    </div>
  )
}
