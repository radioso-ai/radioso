import { describe, expect, it } from 'vitest'

import { parseCloudRegions, parseCloudRegionsEnv, regionSignInUrl, resolveRegionChoice } from '@/lib/cloud-regions'

const eu = { label: 'EU', appUrl: 'https://app.example.com' }
const us = { label: 'US', appUrl: 'https://app-us.example.com' }

describe('parseCloudRegions', () => {
  it('keeps each region with a label and an http(s) dashboard origin', () => {
    expect(parseCloudRegions([
      { label: ' EU ', appUrl: 'https://app.example.com/' },
      { label: 'US', appUrl: 'https://app-us.example.com' },
    ])).toEqual([eu, us])
  })

  it('drops entries without a label, with a non-http URL or one carrying a path, or repeating an origin', () => {
    expect(parseCloudRegions([
      eu,
      { label: '', appUrl: 'https://blank.example.com' },
      { label: 'FTP', appUrl: 'ftp://files.example.com' },
      { label: 'Broken', appUrl: 'not a url' },
      { label: 'Sub-path', appUrl: 'https://example.com/us' },
      { label: 'Query', appUrl: 'https://query.example.com/?region=us' },
      { label: 'EU again', appUrl: 'https://app.example.com' },
      'US',
      us,
    ])).toEqual([eu, us])
  })

  it('keeps a two-letter flag code, lower-cased, and drops any other flag without dropping the region', () => {
    expect(parseCloudRegions([
      { ...eu, flag: 'EU' },
      { ...us, flag: 'usa' },
      { label: 'Canada', appUrl: 'https://app-ca.example.com', flag: null },
    ])).toEqual([
      { ...eu, flag: 'eu' },
      us,
      { label: 'Canada', appUrl: 'https://app-ca.example.com' },
    ])
  })

  it('reads anything that is not a list as no regions', () => {
    expect(parseCloudRegions(undefined)).toEqual([])
    expect(parseCloudRegions({ label: 'EU', appUrl: 'https://app.example.com' })).toEqual([])
  })
})

describe('parseCloudRegionsEnv', () => {
  it('parses the JSON list the deployment sets', () => {
    expect(parseCloudRegionsEnv(JSON.stringify([eu, us]))).toEqual([eu, us])
  })

  it('reads an unset, blank, or malformed value as no regions', () => {
    expect(parseCloudRegionsEnv(undefined)).toEqual([])
    expect(parseCloudRegionsEnv('  ')).toEqual([])
    expect(parseCloudRegionsEnv('[{"label":')).toEqual([])
  })
})

describe('resolveRegionChoice', () => {
  it('marks the region the page is served from', () => {
    expect(resolveRegionChoice([eu, us], 'https://app-us.example.com')).toEqual({ current: us, regions: [eu, us] })
  })

  it('offers no choice with fewer than two regions', () => {
    expect(resolveRegionChoice([eu], 'https://app.example.com')).toBeNull()
    expect(resolveRegionChoice([], 'https://app.example.com')).toBeNull()
  })

  it('offers no choice when the page is served from an origin outside the list', () => {
    expect(resolveRegionChoice([eu, us], 'https://radioso-frontend.run.example')).toBeNull()
    expect(resolveRegionChoice([eu, us], '')).toBeNull()
  })
})

describe('regionSignInUrl', () => {
  it('opens the same auth page on the other region', () => {
    expect(regionSignInUrl(us, '/login')).toBe('https://app-us.example.com/login')
    expect(regionSignInUrl(eu, '/signup')).toBe('https://app.example.com/signup')
  })
})
