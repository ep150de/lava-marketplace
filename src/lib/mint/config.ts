/**
 * Wall of Entropy mint configuration.
 *
 * The delegate target must be inscribed before minting: set
 * NEXT_PUBLIC_WALL_DELEGATE_INSCRIPTION_ID to its inscription ID.
 */
/**
 * Inscribed Wall of Entropy (block 981150, parent #152930).
 * The env var can override this if the wall is ever re-inscribed.
 */
export const WALL_DELEGATE_INSCRIPTION_ID =
  process.env.NEXT_PUBLIC_WALL_DELEGATE_INSCRIPTION_ID ||
  "2693c8f9e8540ebfc7ddf7c67e68b7a6a726c9ef0645698bc96d68843326a157i0";

export const MINT_COLLECTION_NAME = "Wall of Entropy";
export const MINT_POSTAGE_SATS = 546;
export const MINT_PRICE_SATS = 10_000;
export const MINT_END_BLOCK = 1_000_000;

/**
 * Recovery panels are hidden for now (they made the site feel broken).
 * Recovery data stays in localStorage; nothing is deleted.
 */
export const MINT_RECOVERY_UI_ENABLED = false;
