import sharp from "sharp";

import { buildPdf, tableGrid, type PdfImage, type PdfLine, type PdfPage } from "./documentFileFixtures.js";

/** A4 in points. */
const A4: [number, number] = [595, 842];

/** A deterministic stream of bytes, so the manual is the same file on every run. */
const randomBytes = (seed: number) => {
  let state = seed >>> 0;
  return (): number => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return state >>> 24;
  };
};

/** A photograph-like picture: broad colour fields with fine grain, which a JPEG stores at about a photo's size. */
const photo = async (width: number, height: number, seed: number): Promise<Buffer> => {
  const next = randomBytes(seed);
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 3;
      const grain = (next() & 7) - 4;
      pixels[at] = Math.max(0, Math.min(255, 128 + 90 * Math.sin((x + seed) / 97) + grain));
      pixels[at + 1] = Math.max(0, Math.min(255, 128 + 80 * Math.cos((y - seed) / 71) + grain));
      pixels[at + 2] = Math.max(0, Math.min(255, 128 + 70 * Math.sin((x + y) / 131) + grain));
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 85 }).toBuffer();
};

/** A screenshot-like picture: a light window of panels, buttons and rows of small dark glyphs, as fine print. */
const screenshot = async (width: number, height: number, seed: number): Promise<Buffer> => {
  const next = randomBytes(seed);
  const pixels = Buffer.alloc(width * height * 3, 246);
  const fill = (left: number, top: number, w: number, h: number, rgb: [number, number, number]) => {
    for (let y = Math.max(0, top); y < Math.min(height, top + h); y += 1) {
      for (let x = Math.max(0, left); x < Math.min(width, left + w); x += 1) pixels.set(rgb, (y * width + x) * 3);
    }
  };
  fill(0, 0, width, Math.round(height * 0.06), [52, 84, 140]);
  fill(0, Math.round(height * 0.06), Math.round(width * 0.2), height, [230, 233, 238]);
  for (let row = Math.round(height * 0.1); row < height - 14; row += 14) {
    let x = Math.round(width * 0.23);
    while (x < width - 40) {
      const word = 6 + (next() % 40);
      for (let glyph = 0; glyph < word; glyph += 5) fill(x + glyph, row + (next() % 2), 4, 7 + (next() % 2), [30, 30, 36]);
      x += word + 6;
      if (next() < 8) break;
    }
    if (next() < 20) fill(Math.round(width * 0.7), row - 2, 90, 12, [40 + (next() % 60), 120, 200]);
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
};

const jpeg = (data: Buffer, width: number, height: number, place: NonNullable<PdfImage["place"]>): PdfImage => ({
  width,
  height,
  data,
  filter: "DCTDecode",
  place,
});

/** Paragraphs of small print, top down from `top`, in the language-neutral filler a manual's body would be. */
const finePrint = (top: number, count: number, seed: number): PdfLine[] =>
  Array.from({ length: count }, (_unused, index) => ({
    text: `Step ${seed}.${index + 1}: set dial ${(seed * 7 + index) % 12} to position ${(index * 13) % 9}, then hold the reset key for ${3 + (index % 4)} seconds and check that the status lamp turns green.`,
    y: top - index * 9,
    fontSize: 6.5,
  }));

/**
 * An invented, figure-heavy product manual: eleven A4 pages of small print, screenshots, ruled
 * tables and large photographic posters (one about 40% of a page, one filling most of a page),
 * about 9 MB, built the same on every run. It stands for the manuals whose page reading and
 * picture capture set the document worker's memory peak.
 */
export const buildFigureHeavyManual = async (): Promise<Buffer> => {
  const posterTall = await photo(2480, 3508, 1);
  const posterWide = await photo(3508, 2480, 2);
  const posterSquare = await photo(3000, 2250, 3);
  const posterHalf = await photo(3200, 2400, 4);
  const screens = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map((seed) => screenshot(1920, 1200, 10 + seed)));
  const smallScreens = await Promise.all([1, 2, 3, 4].map((seed) => screenshot(1280, 800, 30 + seed)));
  const page = (pageNumber: number, rest: Omit<PdfPage, "size" | "text">): PdfPage => ({
    size: A4,
    text: `Harbour light controller, part ${pageNumber}`,
    ...rest,
  });
  const pages: PdfPage[] = [
    page(1, { lines: finePrint(690, 30, 1), images: [jpeg(screens[0], 1920, 1200, [450, 0, 0, 281, 72, 120])] }),
    page(2, { lines: finePrint(300, 25, 2), images: [jpeg(posterSquare, 3000, 2250, [520, 0, 0, 390, 37, 400])] }),
    page(3, {
      lines: finePrint(420, 10, 3),
      images: [jpeg(screens[1], 1920, 1200, [400, 0, 0, 250, 97, 440]), jpeg(screens[2], 1920, 1200, [400, 0, 0, 250, 97, 80])],
    }),
    page(4, { images: [jpeg(posterTall, 2480, 3508, [520, 0, 0, 736, 37, 40])] }),
    page(5, {
      lines: [{ text: "Model  Length  Rating", x: 80, y: 650 }, { text: "HL-1  12 m  IP65", x: 80, y: 625 }, ...finePrint(400, 12, 5)],
      rules: tableGrid({ x: 72, y: 590, width: 320, height: 75, rows: 3, columns: 3 }),
      images: [jpeg(screens[3], 1920, 1200, [400, 0, 0, 250, 97, 60])],
    }),
    page(6, {
      images: smallScreens.map((data, index) => jpeg(data, 1280, 800, [250, 0, 0, 156, index % 2 === 0 ? 40 : 305, index < 2 ? 500 : 250])),
    }),
    page(7, { lines: finePrint(300, 25, 7), images: [jpeg(posterHalf, 3200, 2400, [520, 0, 0, 390, 37, 400])] }),
    page(8, { lines: finePrint(690, 30, 8), images: [jpeg(screens[4], 1920, 1200, [450, 0, 0, 281, 72, 120])] }),
    page(9, { lines: finePrint(330, 30, 9), images: [jpeg(posterWide, 3508, 2480, [560, 0, 0, 396, 17, 400])] }),
    page(10, {
      lines: finePrint(420, 10, 10),
      images: [jpeg(screens[5], 1920, 1200, [400, 0, 0, 250, 97, 440]), jpeg(screens[6], 1920, 1200, [400, 0, 0, 250, 97, 80])],
    }),
    page(11, { lines: finePrint(690, 30, 11), images: [jpeg(screens[7], 1920, 1200, [450, 0, 0, 281, 72, 120])] }),
  ];
  return buildPdf(pages);
};
