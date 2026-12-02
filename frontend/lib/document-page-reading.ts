import type { DocumentSummary } from './api-types'

const pages = (count: number) => `${count} PDF ${count === 1 ? 'page' : 'pages'}`

/** The line a document shows when reading its PDF pages left some of them as text only, or read none. */
export const pageReadingNote = (pageReading: DocumentSummary['pageReading']): string | null => {
  if (pageReading?.outcome === 'skipped') {
    return pageReading.reason === 'model_cannot_read'
      ? "Figures and tables not read: the workspace's chat model can't read images."
      : "Figures and tables not read: this PDF's layout couldn't be read."
  }
  if (pageReading?.outcome !== 'degraded') return null
  const lines = [
    pageReading.pagesOverQuota > 0 ? `Plan usage ran out: ${pages(pageReading.pagesOverQuota)} kept only their text.` : null,
    pageReading.pagesFailed > 0 ? `${pages(pageReading.pagesFailed)} couldn't be read and kept only their text. Reprocess to try again.` : null,
  ].filter((line) => line !== null)
  return lines.length > 0 ? lines.join(' ') : null
}
