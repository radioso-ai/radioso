import type { DocumentDetails, DocumentReading } from './api-types'

/** The document-view shapes, derived from the generated SDK types so the contract has one source. */

export type DocumentOriginal = NonNullable<DocumentDetails['original']>

export type DocumentImage = NonNullable<DocumentDetails['images']>[number]

/** The fields of a document's detail the views read; a list summary carries none of them. */
export type DocumentViewFields = Partial<Pick<DocumentDetails, 'original' | 'images'>>

export type { DocumentReading }

export type ReadingSection = DocumentReading['pages'][number]['sections'][number]
