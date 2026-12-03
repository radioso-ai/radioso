/**
 * The widest stored copy no wider than `width`, or null when every copy is wider. A picture stored
 * before a wider copy existed answers that width with the widest it has, instead of with nothing.
 * Copies are recorded under the width of the slot they fill, so a narrow source's copy answers
 * its slot's width and the ones wider than it.
 */
export const widestRenditionWithin = <T extends { readonly width: number }>(
  renditions: readonly T[],
  width: number,
): T | null =>
  renditions.reduce<T | null>(
    (best, entry) => (entry.width <= width && (best === null || entry.width > best.width) ? entry : best),
    null,
  );
