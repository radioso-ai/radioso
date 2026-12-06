import { describe, expect, it } from 'vitest'

import { pageReadingNote } from '@/lib/document-page-reading'

const report = (overrides: Partial<NonNullable<Parameters<typeof pageReadingNote>[0]>> = {}) => ({
  outcome: 'read' as const,
  reason: null,
  pagesSelected: 4,
  pagesRead: 4,
  pagesFailed: 0,
  pagesOverQuota: 0,
  ...overrides,
})

describe('pageReadingNote', () => {
  it('says nothing when every page was read, or there was nothing to read', () => {
    expect(pageReadingNote(report())).toBeNull()
    expect(pageReadingNote(null)).toBeNull()
    expect(pageReadingNote(undefined)).toBeNull()
  })

  it('names the pages that kept only their text, and why', () => {
    expect(pageReadingNote(report({ outcome: 'degraded', pagesRead: 3, pagesFailed: 1 }))).toContain('1 PDF page ')
    expect(pageReadingNote(report({ outcome: 'degraded', pagesRead: 1, pagesOverQuota: 3 }))).toMatch(/^Plan usage ran out: 3 PDF pages/)
    const both = pageReadingNote(report({ outcome: 'degraded', pagesRead: 0, pagesFailed: 2, pagesOverQuota: 2 }))
    expect(both).toContain('Plan usage ran out: 2 PDF pages')
    expect(both).toContain("2 PDF pages couldn't be read")
  })

  it('says why no page was read', () => {
    expect(pageReadingNote(report({ outcome: 'skipped', reason: 'model_cannot_read', pagesRead: 0 }))).toContain("can't read images")
    expect(pageReadingNote(report({ outcome: 'skipped', reason: 'layout_unreadable', pagesRead: 0 }))).toContain('layout')
  })
})
