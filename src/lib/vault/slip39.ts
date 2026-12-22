import { Buffer } from "buffer";
import { combineMnemonics, decodeMnemonics, generateMnemonics } from "shamir-mnemonic-ts";

/**
 * SLIP-39 secret sharing for vault backups.
 *
 * 3-of-5 flat sharing: any three shares reconstruct the secret; two reveal
 * nothing (information-theoretic Shamir over GF(256)).
 *
 * The `shamir-mnemonic-ts` implementation is validated against all 45 official
 * SLIP-39 test vectors (including the extendable "TREZOR" passphrase vectors)
 * and rejects insufficient or mismatched share sets.
 */

export const VAULT_SHARE_THRESHOLD = 3;
export const VAULT_SHARE_COUNT = 5;

/** Default iteration exponent (1 => 20000 PBKDF2 rounds, the spec default). */
const ITERATION_EXPONENT = 1;

/**
 * Split a vault secret into five SLIP-39 mnemonic shares (3 required).
 * The secret must have an even byte length (32-byte vault secrets qualify).
 */
export function splitVaultSecret(
  secret: Uint8Array,
  passphrase: string = ""
): string[] {
  if (secret.length % 2 !== 0) {
    throw new Error("Vault secret must have an even byte length for SLIP-39");
  }

  const groups = generateMnemonics(
    1,
    [[VAULT_SHARE_THRESHOLD, VAULT_SHARE_COUNT]],
    Buffer.from(secret),
    passphrase,
    true,
    ITERATION_EXPONENT
  );

  return groups[0];
}

/**
 * Reconstruct a vault secret from any three (or more) shares.
 * Throws if the shares are insufficient, mismatched or corrupt.
 */
export function combineVaultShares(
  shares: string[],
  passphrase: string = ""
): Uint8Array {
  return new Uint8Array(combineMnemonics(shares, passphrase));
}

/**
 * Validate one share on its own: word count, word list, checksum and
 * metadata. Does not reconstruct the secret.
 */
export function isValidVaultShare(share: string): boolean {
  try {
    decodeMnemonics([share]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Check that a set of shares belongs to the same share set (same identifier
 * and threshold) without reconstructing the secret.
 */
export function sharesBelongTogether(shares: string[]): boolean {
  try {
    const groups = decodeMnemonics(shares);
    let identifier: number | null = null;
    for (const group of groups.values()) {
      for (const share of group) {
        if (identifier === null) identifier = share.identifier;
        else if (share.identifier !== identifier) return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}
