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
 * Opens a PDF for drawing its pages as images. Drawing runs in this process, with no font
 * program compiled into a function and no system fonts. Close it when done.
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
  return {
    pageCount: document.numPages,
    /** The page drawn at `scale` (1 is 72 dpi), scaled down to fit `maxPixels`, as a PNG within `maxBytes` or else a JPEG. */
    async render(pageNumber, { scale = 3, maxPixels = DEFAULT_MAX_PIXELS, maxBytes = DEFAULT_MAX_BYTES } = {}) {
      const page = await document.getPage(pageNumber);
      try {
        const natural = page.getViewport({ scale: 1 });
        const fitted = Math.min(scale, Math.sqrt(maxPixels / (natural.width * natural.height)));
        const viewport = page.getViewport({ scale: fitted });
        const width = Math.floor(viewport.width);
        const height = Math.floor(viewport.height);
        const { canvas, context } = document.canvasFactory.create(width, height);
        try {
          context.fillStyle = "#ffffff";
          context.fillRect(0, 0, width, height);
          await withTimeout(page.render({ canvas, canvasContext: context, viewport }), RENDER_TIMEOUT_MS);
          const png = Buffer.from(await canvas.encode("png"));
          if (png.length <= maxBytes) return { image: png, mediaType: "image/png", width, height };
          return { image: Buffer.from(await canvas.encode("jpeg", JPEG_QUALITY)), mediaType: "image/jpeg", width, height };
        } finally {
          document.canvasFactory.destroy({ canvas, context });
        }
      } finally {
        page.cleanup();
      }
    },
    async close() {
      await loading.destroy();
    },
  };
};
