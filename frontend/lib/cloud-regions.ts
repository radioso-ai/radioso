import { z } from 'zod'

/**
 * One region a visitor can sign in to. Each region is a separate deployment with its
 * own accounts and data, so choosing one means opening its dashboard, not changing a
 * setting here.
 */
export interface CloudRegion {
  label: string
  /** Origin of the region's dashboard, such as `https://app.example.com`. */
  appUrl: string
  /** Lower-case two-letter code of the flag shown beside the label, such as `eu` or `us`. */
  flag?: string
}

interface RegionChoice {
  /** The region this page is served from. */
  current: CloudRegion
  regions: CloudRegion[]
}

export type RegionSignInPath = '/login' | '/signup'

const cloudRegionSchema = z.object({
  label: z.string().trim().min(1),
  appUrl: z.string(),
  flag: z.unknown().optional(),
})

const FLAG_CODE = /^[a-z]{2}$/

// A flag only decorates the label, so an unusable one is dropped and the region kept.
const toFlagCode = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined
  const code = value.trim().toLowerCase()
  return FLAG_CODE.test(code) ? code : undefined
}

// A region is a whole deployment, so its dashboard URL is an origin. A path
// would be dropped on the way to `/login`, so an entry with one is refused.
const toHttpOrigin = (value: string): string | null => {
  try {
    const url = new URL(value)
    const isOrigin = url.pathname === '/' && !url.search && !url.hash
    return isOrigin && (url.protocol === 'https:' || url.protocol === 'http:') ? url.origin : null
  } catch {
    return null
  }
}

/** Valid regions from an untrusted list, first entry per dashboard origin kept. */
export const parseCloudRegions = (value: unknown): CloudRegion[] => {
  if (!Array.isArray(value)) return []
  const regions: CloudRegion[] = []
  for (const entry of value) {
    const parsed = cloudRegionSchema.safeParse(entry)
    if (!parsed.success) continue
    const appUrl = toHttpOrigin(parsed.data.appUrl)
    if (!appUrl || regions.some((region) => region.appUrl === appUrl)) continue
    const flag = toFlagCode(parsed.data.flag)
    regions.push(flag ? { label: parsed.data.label, appUrl, flag } : { label: parsed.data.label, appUrl })
  }
  return regions
}

/** The deployment's `RADIOSO_CLOUD_REGIONS` value: a JSON list of `{ label, appUrl, flag? }`. */
export const parseCloudRegionsEnv = (raw: string | undefined): CloudRegion[] => {
  if (!raw?.trim()) return []
  try {
    return parseCloudRegions(JSON.parse(raw))
  } catch {
    return []
  }
}

/**
 * The choice a sign-in page offers. There is none unless the page is served from one of
 * two or more listed regions, since an unlisted origin cannot say which region it is.
 */
export const resolveRegionChoice = (regions: CloudRegion[], pageOrigin: string): RegionChoice | null => {
  if (regions.length < 2) return null
  const current = regions.find((region) => region.appUrl === pageOrigin)
  return current ? { current, regions } : null
}

export const regionSignInUrl = (region: CloudRegion, path: RegionSignInPath): string => `${region.appUrl}${path}`
