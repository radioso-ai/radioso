// Copies the pdf.js data the Original view needs into public/pdfjs, which is gitignored: character
// maps for CJK PDFs, the standard font files for PDFs that do not embed theirs, and the JPEG 2000
// decoder. Run before dev and build, so the files always match the installed pdfjs-dist.
import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const frontendRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const pdfjsRoot = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
const target = path.join(frontendRoot, 'public', 'pdfjs')

rmSync(target, { recursive: true, force: true })
mkdirSync(target, { recursive: true })
for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
  cpSync(path.join(pdfjsRoot, folder), path.join(target, folder), { recursive: true })
}
