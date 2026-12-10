'use client'

import { SegmentedControl } from '@/components/ui/segmented-control'
import { useDashboardOrigin, useRuntimeConfig } from '@/hooks/use-runtime-config'
import { regionSignInUrl, resolveRegionChoice, type RegionSignInPath } from '@/lib/cloud-regions'

// Accounts live in one region, so picking another opens that region's own page
// rather than changing anything on this one.
export function RegionSwitcher({ path }: { path: RegionSignInPath }) {
  const { regions } = useRuntimeConfig()
  const choice = resolveRegionChoice(regions, useDashboardOrigin())
  if (!choice) return null

  return (
    <div className="flex items-center justify-between gap-3">
      <span aria-hidden className="text-sm text-muted-foreground">Data region</span>
      <SegmentedControl
        aria-label="Data region"
        value={choice.current.appUrl}
        options={choice.regions.map((region) => ({ value: region.appUrl, label: region.label }))}
        onValueChange={(appUrl) => {
          const region = choice.regions.find((candidate) => candidate.appUrl === appUrl)
          if (region && region !== choice.current) window.location.assign(regionSignInUrl(region, path))
        }}
      />
    </div>
  )
}
