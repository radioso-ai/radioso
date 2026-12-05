import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { MarkdownContent } from '@/components/markdown/markdown-content'

const count = (html: string, tag: string) => html.split(`<${tag}`).length - 1

describe('keepLineBreaks', () => {
  it('turns newlines inside a paragraph into line breaks, and leaves tables as tables', () => {
    const html = renderToStaticMarkup(<MarkdownContent content={'Intake\nFilter\nPump\n\n| A | B |\n| - | - |\n| 1 | 2 |'} variant="document" keepLineBreaks />)
    expect(count(html, 'br')).toBe(2)
    expect(count(html, 'table')).toBe(1)
  })

  it('keeps ordinary markdown semantics without it', () => {
    expect(count(renderToStaticMarkup(<MarkdownContent content={'Intake\nFilter'} variant="document" />), 'br')).toBe(0)
  })
})
