/**
 * Which of a file's embedded pictures a read holds the bytes of, asked in reading order with each
 * one's key and size: each one the caller does not already have, until one would pass the byte
 * budget, and none after that one, so the pictures held are always the first ones still wanted.
 * The first one still wanted is held whatever its size, so one picture larger than the budget never
 * stops the ones after it. The budget counts the bytes held, so the caller holds exactly the bytes
 * it asked about; it answers whether to hold them.
 */
export const heldImageBytes = ({ maxTotalBytes, knownImages }) => {
  let totalBytes = 0;
  let spent = false;
  return (sha256, length) => {
    if (knownImages.has(sha256) || spent) return false;
    if (totalBytes > 0 && totalBytes + length > maxTotalBytes) {
      spent = true;
      return false;
    }
    totalBytes += length;
    return true;
  };
};
