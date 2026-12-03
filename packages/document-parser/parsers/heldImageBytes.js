/**
 * Which of a file's embedded pictures a read holds the bytes of, asked in reading order: each one
 * the caller does not already have, until one would pass the byte budget, and none after that one,
 * so the pictures held are always the first ones still wanted. The first one still wanted is held
 * whatever its size, so one picture larger than the budget never stops the ones after it. Returns
 * the bytes to hold, or null.
 */
export const heldImageBytes = ({ maxTotalBytes, knownImages }) => {
  let totalBytes = 0;
  let spent = false;
  return (sha256, bytes) => {
    if (knownImages.has(sha256) || spent) return null;
    if (totalBytes > 0 && totalBytes + bytes.length > maxTotalBytes) {
      spent = true;
      return null;
    }
    totalBytes += bytes.length;
    return bytes;
  };
};
