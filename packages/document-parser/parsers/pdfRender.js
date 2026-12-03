import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);

/** A rendered page larger than this is scaled down to fit, so one oversized page cannot exhaust memory. */
const DEFAULT_MAX_PIXELS = 6_000_000;
/**
 * A PNG past this many bytes (a full-page photo) is sent as a JPEG instead: vision providers cap an
 * image's size (5 MB on some), and a photo compresses far better as a JPEG.
 */
const DEFAULT_MAX_BYTES = 3_500_000;
const JPEG_QUALITY = 85;
/** A page that takes longer than this to render is given up on. */
const RENDER_TIMEOUT_MS = 30_000;

let loaded;

/** pdf.js for drawing, loaded on first use only: parsing text never pays for it. */
const loadRenderer = () => {
  loaded ??= (async () => {
    const root = dirname(require.resolve("pdfjs-dist/package.json"));
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    return {
      pdfjs,
      assets: {
        // Fonts a PDF names without embedding (Helvetica, Times) are drawn from pdf.js's own copies.
        standardFontDataUrl: join(root, "standard_fonts/"),
        cMapUrl: join(root, "cmaps/"),
        cMapPacked: true,
        wasmUrl: join(root, "wasm/"),
      },
    };
  })();
  return loaded;
};

const withTimeout = (task, timeoutMs) => {
  let timer;
  return Promise.race([
    task.promise,
    new Promise((_resolve, reject) => {
      timer = setTimeout(() => {
        task.cancel();
        reject(new Error("Rendering the page took too long"));
      }, timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
};

/**
 * The canvas as a PNG, when it is within `maxBytes`. Canvases are encoded on this thread, not the
 * thread pool: the allocator keeps what a pool thread's encode freed for that thread, so encoding
 * there leaves the worker tens of MiB larger after a figure-heavy document, for the same bytes.
 */
const pngWithin = (canvas, maxBytes) => {
  const png = canvas.encodeSync("png");
  return png.length <= maxBytes ? png : null;
};

/**
 * The page, or only the `region` of it (a box in its device space at scale 1), drawn at `scale` (1
 * is 72 dpi), scaled down to fit `maxPixels`, as a PNG within `maxBytes` or else a JPEG. The canvas
 * is let go before this returns, and a PNG past the budget before the JPEG is encoded.
 */
const drawPage = async (document, page, { scale = 3, maxPixels = DEFAULT_MAX_PIXELS, maxBytes = DEFAULT_MAX_BYTES, region } = {}) => {
  const natural = page.getViewport({ scale: 1 });
  const area = region
    ? { left: region.left, top: region.top, width: region.right - region.left, height: region.bottom - region.top }
    : { left: 0, top: 0, width: natural.width, height: natural.height };
  if (!(area.width > 0 && area.height > 0)) throw new Error("The region to draw is empty");
  const fitted = Math.min(scale, Math.sqrt(maxPixels / (area.width * area.height)));
  // The region's top left is moved to the canvas's top left; what lies outside it is not drawn.
  const viewport = page.getViewport({ scale: fitted, offsetX: -area.left * fitted, offsetY: -area.top * fitted });
  const width = Math.floor(area.width * fitted);
  const height = Math.floor(area.height * fitted);
  const { canvas, context } = document.canvasFactory.create(width, height);
  try {
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    await withTimeout(page.render({ canvas, canvasContext: context, viewport }), RENDER_TIMEOUT_MS);
    const png = pngWithin(canvas, maxBytes);
    if (png) return { image: png, mediaType: "image/png", width, height };
    return { image: canvas.encodeSync("jpeg", JPEG_QUALITY), mediaType: "image/jpeg", width, height };
  } finally {
    document.canvasFactory.destroy({ canvas, context });
  }
};

/**
 * Opens a PDF for drawing its pages as images. Drawing runs in this process, with no font
 * program compiled into a function and no system fonts. One page is open at a time: a page asked
 * for while another is drawn waits until that one is let go, and a page is let go (what pdf.js
 * decoded and built to draw it) as soon as its drawing ends, so the memory drawing takes is one
 * page's whatever the number of callers. Close it when done.
 */
export const openPdfPageRenderer = async ({ buffer }) => {
  const { pdfjs, assets } = await loadRenderer();
  const loading = pdfjs.getDocument({
    // A copy with its own memory: pdf.js may transfer or read past a Buffer's view.
    data: new Uint8Array(buffer),
    ...assets,
    isEvalSupported: false,
    useSystemFonts: false,
    verbosity: 0,
  });
  const document = await loading.promise;
  let previous = Promise.resolve();
  /**
   * Opens the page once every page asked for before it is let go, hands it to `draw` to draw as
   * many times as it needs (pdf.js decodes its pictures once for all of them), and lets it go.
   */
  const withPage = (pageNumber, draw) => {
    const turn = previous.then(async () => {
      const page = await document.getPage(pageNumber);
      try {
        return await draw({ render: (options) => drawPage(document, page, options) });
      } finally {
        page.cleanup();
      }
    });
    previous = turn.then(() => undefined, () => undefined);
    return turn;
  };
  return {
    pageCount: document.numPages,
    withPage,
    render: (pageNumber, options) => withPage(pageNumber, (page) => page.render(options)),
    async close() {
      await previous;
      await loading.destroy();
    },
  };
};
