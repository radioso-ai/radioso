import { createHash } from "node:crypto";
import { crc32, createDeflate } from "node:zlib";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Speed over size: the image is decoded and re-encoded again before anything keeps it. */
const COMPRESSION_LEVEL = 1;
/** Rows are deflated a batch of about this many bytes at a time, so no filtered copy of the whole image is ever made. */
const BATCH_BYTES = 1024 * 1024;
const DEFLATED_PART_BYTES = 256 * 1024;

/** PNG colour type and bit depth per pixel layout, with the bytes one row of `width` pixels takes. */
const LAYOUTS = {
  gray1: { colorType: 0, bitDepth: 1, rowBytes: (width) => (width + 7) >> 3 },
  rgb8: { colorType: 2, bitDepth: 8, rowBytes: (width) => width * 3 },
  rgba8: { colorType: 6, bitDepth: 8, rowBytes: (width) => width * 4 },
};

const chunk = (type, data) => {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length, 0);
  header.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(data, crc32(Buffer.from(type, "ascii"))) >>> 0, 0);
  return Buffer.concat([header, data, crc]);
};

/**
 * The rows, each stored as it is (filter type 0), deflated as one stream fed a batch of rows at a
 * time. Deflate's output does not depend on how its input is split, so this is the stream the whole
 * filtered image deflated at once gives.
 */
const deflateRows = (pixels, rowBytes, height) => new Promise((resolve, reject) => {
  const deflate = createDeflate({ level: COMPRESSION_LEVEL, chunkSize: DEFLATED_PART_BYTES });
  const parts = [];
  deflate.on("data", (part) => parts.push(part));
  deflate.on("error", reject);
  deflate.on("end", () => resolve(parts));
  const rowsPerBatch = Math.max(1, Math.floor(BATCH_BYTES / (rowBytes + 1)));
  const writeFrom = (first) => {
    for (let row = first; row < height; row += rowsPerBatch) {
      const rows = Math.min(rowsPerBatch, height - row);
      // Zeroed: each row's leading byte is its filter type, 0.
      const batch = Buffer.alloc(rows * (rowBytes + 1));
      for (let index = 0; index < rows; index += 1) {
        batch.set(pixels.subarray((row + index) * rowBytes, (row + index + 1) * rowBytes), index * (rowBytes + 1) + 1);
      }
      if (!deflate.write(batch)) {
        deflate.once("drain", () => writeFrom(row + rows));
        return;
      }
    }
    deflate.end();
  };
  writeFrom(0);
});

/**
 * Wraps raw pixel rows in a PNG, so they reach the image codec as a file it reads, and keys it by
 * the SHA-256 of its bytes. Rows are packed with no padding beyond the byte that ends a 1-bit row;
 * a buffer of any other length is refused. The PNG is kept as the parts it was deflated in: the
 * key is read from them, and `bytes()` joins them into one buffer only for a caller that keeps it.
 */
export const encodePng = async ({ width, height, layout, pixels }) => {
  const format = LAYOUTS[layout];
  if (!format || !Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return null;
  const rowBytes = format.rowBytes(width);
  if (pixels.length !== rowBytes * height) return null;

  const deflated = await deflateRows(pixels, rowBytes, height);
  const deflatedLength = deflated.reduce((total, part) => total + part.length, 0);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = format.bitDepth;
  header[9] = format.colorType;
  const idatStart = Buffer.alloc(8);
  idatStart.writeUInt32BE(deflatedLength, 0);
  idatStart.write("IDAT", 4, "ascii");
  const idatCrc = Buffer.alloc(4);
  idatCrc.writeUInt32BE(deflated.reduce((crc, part) => crc32(part, crc), crc32(Buffer.from("IDAT", "ascii"))) >>> 0, 0);
  const parts = [PNG_SIGNATURE, chunk("IHDR", header), idatStart, ...deflated, idatCrc, chunk("IEND", Buffer.alloc(0))];
  const length = parts.reduce((total, part) => total + part.length, 0);
  const digest = createHash("sha256");
  for (const part of parts) digest.update(part);
  return { sha256: digest.digest("hex"), length, bytes: () => Buffer.concat(parts, length) };
};
