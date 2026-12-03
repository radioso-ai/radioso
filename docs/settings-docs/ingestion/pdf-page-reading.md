---
title: "Read Figures and Tables in PDFs"
description: "How Radioso reads the pages of an uploaded PDF that carry pictures or ruled tables and adds what they show to the document's searchable text."
last_updated: 2026-12-03
---

# Read Figures and Tables in PDFs

## Summary
Let agents answer from the screenshots, diagrams, photos, and ruled tables inside your PDFs, not only from the text layer.

## Details
### Overview

PDF page reading is on by default. When a PDF is processed, Radioso finds the pages that carry pictures or ruled tables and reads them with the workspace's chat model, when that model reads images. Up to four of a page's largest pictures are also drawn on their own, closer, so the small print in a screenshot or a poster stays legible. A picture covering most of the page is read from the page image. What the figures and tables show is added to the document's searchable text, so an agent can answer a question about a screenshot or a table cell.

When a screenshot marks the option to set (a highlight box, a colour, a tick), the marked option is what the text records as the setting, with the value the screen shows next to it. A table keeps each value in its own row and column, and an empty cell stays empty.

When lines or arrows join the labels of a diagram, such as a poster that joins each model to the update it needs, each line is recorded as one path from where it starts to where it ends, with every box it passes through. The text then says which case leads to which action, and a label stays on its path even when a table in the same figure repeats it.

The PDF's own text is kept verbatim. Page reading adds to it.

### Cost

Each page read counts against the plan's usage: 0.3 of a conversation per page on Radioso Cloud plans. Pages without pictures or ruled tables are not read.

### Turning It Off

With the setting off, only the PDF's text is indexed. Turn it off when your PDFs are text-only, or when you would rather not spend usage on page reads.

### Existing Documents

A document already processed changes only when it is reprocessed. Existing documents gain figure and table text when you reprocess them with the setting on. A reprocess reuses a page's earlier reading, at no cost, while the file, the chat model, and the way Radioso reads pages are unchanged; when any of them changes, the reprocess reads the page again.
