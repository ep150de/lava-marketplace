/**
 * Wall of Entropy mint configuration.
 *
 * The delegate target must be inscribed before minting: set
 * NEXT_PUBLIC_WALL_DELEGATE_INSCRIPTION_ID to its inscription ID.
 */
export const WALL_DELEGATE_INSCRIPTION_ID =
  process.env.NEXT_PUBLIC_WALL_DELEGATE_INSCRIPTION_ID ?? "";

export const MINT_COLLECTION_NAME = "Wall of Entropy";
export const MINT_POSTAGE_SATS = 546;
export const MINT_PRICE_SATS = 10_000;
export const MINT_END_BLOCK = 1_000_000;
