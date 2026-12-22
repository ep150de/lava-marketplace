import { MEMPOOL_API } from "@/utils/constants";
import type { VaultMode } from "./vault-script";

/**
 * Vault fee sizing.
 *
 * The vault output must pre-fund the future exit so the quantum-safe spend
 * needs no classical fee input (which would expose an EC key at spend time).
 */

/** Estimated exit vsize (vB) by vault mode. */
export const VBYTES_VAULT_EXIT: Record<VaultMode, number> = {
  simple: 200, // hashlock witness only, no signature
  standard: 260, // signature + preimage witness
};

/** Estimated PQSB exit vsize (vB) at level 85. */
export const VBYTES_VAULT_EXIT_PQSB = 1180;

export type VaultFeeMode = VaultMode | "pqsb";

/**
 * Fetch the current mempool minimum fee rate (sat/vB).
 * Falls back to 1 sat/vB if mempool.space is unreachable.
 */
export async function fetchMempoolMinimumFeeRate(): Promise<number> {
  try {
    const res = await fetch(`${MEMPOOL_API}/v1/fees/recommended`, {
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const rate = Number(data.minimumFee);
    return Number.isFinite(rate) && rate > 0 ? rate : 1;
  } catch {
    return 1;
  }
}

/** Fee buffer the vault output must carry for a future exit. */
export function requiredVaultFeeBuffer(
  mode: VaultFeeMode,
  feeRateSatVb: number
): number {
  const vbytes =
    mode === "pqsb" ? VBYTES_VAULT_EXIT_PQSB : VBYTES_VAULT_EXIT[mode];
  return Math.ceil(vbytes * feeRateSatVb);
}

/** Minimum vault output value: inscription postage + exit fee buffer. */
export function minimumVaultOutputValue(
  inscriptionValueSats: number,
  mode: VaultFeeMode,
  feeRateSatVb: number
): number {
  return inscriptionValueSats + requiredVaultFeeBuffer(mode, feeRateSatVb);
}
