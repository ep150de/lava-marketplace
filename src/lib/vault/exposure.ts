import { Buffer } from "buffer";
import * as bitcoin from "bitcoinjs-lib";
import { addressType } from "./vault-script";

/**
 * Public-key exposure scanner for vault candidates.
 *
 * Determines, per holding address, whether an elliptic-curve public key is
 * already exposed on-chain and how urgently the inscription should move.
 */

export type ExposureLevel =
  | "VAULTED"
  | "EXPOSED"
  | "REUSED_ADDRESS"
  | "SHORT_EXPOSURE"
  | "UNKNOWN";

export interface AddressStats {
  fundedTxoCount: number;
  spentTxoCount: number;
  txCount: number;
}

export interface ExposureReport {
  address: string;
  addressType: "p2tr" | "p2wpkh" | "p2sh" | "p2wsh" | "unknown";
  level: ExposureLevel;
  label: string;
  reason: string;
  hasSpendHistory: boolean;
  isReused: boolean;
}

const MEMPOOL_API = "https://mempool.space/api";

interface MempoolAddressStats {
  chain_stats: {
    funded_txo_count: number;
    spent_txo_count: number;
    tx_count: number;
  };
  mempool_stats: {
    funded_txo_count: number;
    spent_txo_count: number;
    tx_count: number;
  };
}

/**
 * Fetch funded/spent transaction-output counts for an address.
 * Falls back to zeros if mempool.space is unreachable.
 */
export async function fetchAddressStats(address: string): Promise<AddressStats> {
  try {
    const res = await fetch(`${MEMPOOL_API}/address/${address}`, {
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data: MempoolAddressStats = await res.json();
    return {
      fundedTxoCount:
        data.chain_stats.funded_txo_count + data.mempool_stats.funded_txo_count,
      spentTxoCount:
        data.chain_stats.spent_txo_count + data.mempool_stats.spent_txo_count,
      txCount: data.chain_stats.tx_count + data.mempool_stats.tx_count,
    };
  } catch {
    return { fundedTxoCount: 0, spentTxoCount: 0, txCount: 0 };
  }
}

/**
 * Classify an address's exposure from its type and on-chain history.
 *
 * - Taproot: the tweaked output key is on-chain from funding, so it is
 *   always long-exposure exposed.
 * - P2WPKH/P2SH: only hashes until first spend; a spend reveals the pubkey.
 * - P2WSH: only the script hash until spend; our vault scripts are hidden.
 */
export function classifyExposure(
  address: string,
  stats: AddressStats,
  isVault: boolean
): ExposureReport {
  const type = addressType(address);
  const hasSpendHistory = stats.spentTxoCount > 0;
  const isReused = stats.fundedTxoCount > 1;

  if (isVault) {
    return {
      address, addressType: type, level: "VAULTED",
      label: "VAULTED",
      reason: "Held by a quantum-safe P2WSH vault script",
      hasSpendHistory, isReused,
    };
  }

  if (type === "p2tr") {
    return {
      address, addressType: type, level: "EXPOSED",
      label: "KEY EXPOSED",
      reason: "Taproot output key is visible on-chain for the life of the UTXO",
      hasSpendHistory, isReused,
    };
  }

  if (type === "p2wpkh" || type === "p2sh") {
    if (hasSpendHistory) {
      return {
        address, addressType: type, level: "EXPOSED",
        label: "KEY REVEALED",
        reason: "This address has already been spent from, revealing its public key",
        hasSpendHistory, isReused,
      };
    }
    if (isReused) {
      return {
        address, addressType: type, level: "REUSED_ADDRESS",
        label: "REUSED ADDRESS",
        reason: "Address reused; the next spend exposes the key to all past outputs",
        hasSpendHistory, isReused,
      };
    }
    return {
      address, addressType: type, level: "SHORT_EXPOSURE",
      label: "SHORT EXPOSURE",
      reason: "Only key hashes on-chain; exposure is limited to spend time",
      hasSpendHistory, isReused,
    };
  }

  if (type === "p2wsh") {
    return {
      address, addressType: type, level: hasSpendHistory ? "EXPOSED" : "SHORT_EXPOSURE",
      label: hasSpendHistory ? "SCRIPT REVEALED" : "UNVERIFIED P2WSH",
      reason: hasSpendHistory
        ? "Witness script already revealed by a previous spend"
        : "Only the script hash is on-chain; script unknown until spend",
      hasSpendHistory, isReused,
    };
  }

  return {
    address, addressType: type, level: "UNKNOWN",
    label: "UNKNOWN TYPE",
    reason: "Unrecognized output type",
    hasSpendHistory, isReused,
  };
}

/** Fetch stats and classify one address. */
export async function assessAddressExposure(
  address: string,
  vaultOutputScripts?: Set<string>
): Promise<ExposureReport> {
  const stats = await fetchAddressStats(address);
  let isVault = false;

  if (vaultOutputScripts && vaultOutputScripts.size > 0) {
    try {
      const outputScript = Buffer.from(
        bitcoin.address.toOutputScript(address, bitcoin.networks.bitcoin)
      ).toString("hex");
      isVault = vaultOutputScripts.has(outputScript.toLowerCase());
    } catch {
      isVault = false;
    }
  }

  return classifyExposure(address, stats, isVault);
}
