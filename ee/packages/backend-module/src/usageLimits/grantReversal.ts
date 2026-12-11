/**
 * The arithmetic every prepaid ledger shares when a grant's payment is refunded or disputed. Pure
 * and unit-free: the conversation ledger works in tenths, the voice ledger in seconds, and each
 * owns its own rows, locks and balance writes.
 */

/** One grant's part of an account's balance: its size less what a reversal already took back. */
interface GrantHolding {
  reference: string;
  held: number;
}

/**
 * What is left of one grant under oldest-first spending: the balance belongs to the newest grants
 * first, so walking from newest to oldest hands each grant its share of what remains. A balance at
 * or under zero (a conversation ledger's grace debt) leaves nothing in any grant.
 */
export const unspentOfGrant = (reference: string, balance: number, newestFirst: readonly GrantHolding[]): number => {
  let remaining = Math.max(0, balance);
  for (const grant of newestFirst) {
    const held = Math.min(remaining, grant.held);
    if (grant.reference === reference) {
      return held;
    }
    remaining -= held;
  }
  return 0;
};

/**
 * How much of a grant one refund or dispute newly returns. `share` is absolute -- how much of the
 * price the customer has had back so far, from 0 to 1 -- and `alreadyReturned` is what earlier
 * events already accounted for, so a repeated share returns nothing and a larger one only the
 * difference.
 */
export const newlyReturned = (grantSize: number, share: number, alreadyReturned: number): number => {
  const returned = Math.round(grantSize * Math.min(1, Math.max(0, share)));
  return Math.max(0, returned - alreadyReturned);
};
