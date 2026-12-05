// A small PDF built in memory from invented text, so no binary fixture is committed. It uses the
// standard Helvetica font and plain drawing operators.

interface PdfPageSpec {
  /** Lines of text, each placed with the font size and position it names. */
  text: Array<{ text: string; x: number; y: number; size?: number; bold?: boolean }>
  /** Filled rectangles, for a picture or a table's rules. */
  /** Draws the JPEG 2000 sample picture in this box. */
  jpx?: { x: number; y: number; width: number; height: number }
  rects?: Array<{ x: number; y: number; width: number; height: number; fill?: [number, number, number]; stroke?: boolean }>
}

// A 32x32 JPEG 2000 picture (red and blue quarters on green), made from invented pixels.
const SAMPLE_JPX = Buffer.from(
  'AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAAIAAAACAAAwcHAAAAAAAPY29scgEAAAAAABAAAACzanAyY/9P/1EALwAAAAAAIAAAACAAAAAAAAAAAAAAACAAAAAgAAAAAAAAAAAAAwcBAQcBAQcBAf9SAAwAAAABAQUEBAAB/1wAE0BASEhQSEhQSEhQSEhQSEhQ/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS4y/5AACgAAAAAALAAB/5OAz7AIAJ/feBAC54CAz7AICH+AgICAgICAgICAgID/2Q==',
  'base64',
).toString('latin1')

const escapePdfText = (value: string) => value.replace(/[\\()]/g, (char) => `\\${char}`)

const contentStream = (page: PdfPageSpec): string => {
  const parts: string[] = []
  for (const rect of page.rects ?? []) {
    if (rect.fill) parts.push(`${rect.fill.join(' ')} rg ${rect.x} ${rect.y} ${rect.width} ${rect.height} re f`)
    if (rect.stroke) parts.push(`0.4 0.4 0.4 RG ${rect.x} ${rect.y} ${rect.width} ${rect.height} re S`)
  }
  if (page.jpx) parts.push(`q ${page.jpx.width} 0 0 ${page.jpx.height} ${page.jpx.x} ${page.jpx.y} cm /Im1 Do Q`)
  parts.push('0 0 0 rg')
  for (const line of page.text) {
    parts.push(`BT /${line.bold ? 'F2' : 'F1'} ${line.size ?? 12} Tf ${line.x} ${line.y} Td (${escapePdfText(line.text)}) Tj ET`)
  }
  return parts.join('\n')
}

const buildPdf = (pages: PdfPageSpec[], size: [number, number] = [595, 842]): Buffer => {
  const objects: string[] = []
  const imageObject = 5 + pages.length * 2
  const pageRefs = pages.map((_, index) => `${5 + index * 2} 0 R`)
  objects.push('<< /Type /Catalog /Pages 2 0 R >>')
  objects.push(`<< /Type /Pages /Kids [${pageRefs.join(' ')}] /Count ${pages.length} >>`)
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>')
  pages.forEach((page, index) => {
    const stream = contentStream(page)
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${size[0]} ${size[1]}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> /XObject << /Im1 ${imageObject} 0 R >> >> /Contents ${6 + index * 2} 0 R >>`,
    )
    objects.push(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`)
  })

  objects.push(`<< /Type /XObject /Subtype /Image /Width 32 /Height 32 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /JPXDecode /Length ${SAMPLE_JPX.length} >>\nstream\n${SAMPLE_JPX}\nendstream`)

  let body = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, 'latin1'))
    body += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  const xrefAt = Buffer.byteLength(body, 'latin1')
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`
  return Buffer.from(body, 'latin1')
}

/** A two-page walking-festival programme: contents and a picture on the first page, a table on the second. */
export const festivalProgrammePdf = (): Buffer =>
  buildPdf([
    {
      rects: [
        { x: 50, y: 560, width: 495, height: 200, fill: [0.55, 0.75, 0.9] },
        { x: 50, y: 560, width: 495, height: 70, fill: [0.35, 0.6, 0.35] },
      ],
      text: [
        { text: 'Lakeside Walking Festival', x: 60, y: 790, size: 26, bold: true },
        { text: 'Contents', x: 60, y: 520, size: 16, bold: true },
        { text: 'Welcome ........ 1', x: 60, y: 495 },
        { text: 'Guided walks ........ 2', x: 60, y: 478 },
        { text: 'Timetable ........ 2', x: 60, y: 461 },
      ],
    },
    {
      rects: [{ x: 60, y: 640, width: 470, height: 90, stroke: true }],
      text: [
        { text: 'Guided walks', x: 60, y: 780, size: 20, bold: true },
        { text: 'Walk', x: 70, y: 712, bold: true },
        { text: 'Start', x: 250, y: 712, bold: true },
        { text: 'Distance', x: 400, y: 712, bold: true },
        { text: 'Heron Point', x: 70, y: 690 },
        { text: '09:30', x: 250, y: 690 },
        { text: '6 km', x: 400, y: 690 },
        { text: 'Birch Hollow', x: 70, y: 668 },
        { text: '11:00', x: 250, y: 668 },
        { text: '9 km', x: 400, y: 668 },
      ],
    },
  ])

/** A long invented document of numbered pages, for the viewer's lazy loading. */
export const manyPagesPdf = (pageCount: number): Buffer =>
  buildPdf(
    Array.from({ length: pageCount }, (_, index) => ({
      text: [{ text: `Trail notes, page ${index + 1}`, x: 60, y: 780, size: 20, bold: true }],
    })),
  )

/** One page that is only a JPEG 2000 picture, to check that pdf.js decodes it without WebAssembly. */
export const jpxPicturePdf = (): Buffer => buildPdf([{ jpx: { x: 100, y: 300, width: 400, height: 400 }, text: [] }])
