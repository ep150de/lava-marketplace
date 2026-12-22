import type { TimelockRecord } from "@/lib/nostr/timelock-schema";
import {
  buildTimelockDescriptor,
  formatLocktime,
  toXOnlyPubkey,
} from "@/lib/psbt/timelock-script";
import { LEAF_VERSION_TAPSCRIPT } from "@/utils/constants";

/**
 * Timelock recovery export.
 *
 * Produces a self-contained kit that does NOT depend on this website:
 * - JSON with every field needed to rebuild the taproot address and PSBT
 * - a human-readable instruction sheet for recovery with Bitcoin Core,
 *   Liana, Sparrow, or manual PSBT tooling.
 */

export interface TimelockRecoveryEntry {
  /** Portable miniscript descriptor (after() = OP_CHECKLOCKTIMEVERIFY) */
  descriptor: string;
  timelockAddress: string;
  lockTxid: string;
  lockVout: number;
  lockedValueSats: number;
  locktime: number;
  locktimeHuman: string;
  ownerOrdinalsAddress: string;
  /** x-only owner key used inside the tapscript */
  ownerXOnlyPubkey: string;
  internalPubkeyHex: string;
  timelockScriptHex: string;
  controlBlockHex: string;
  leafVersionHex: string;
  inscriptionId?: string;
  label?: string;
}

export interface TimelockBackupFile {
  format: "lava-marketplace-timelocks";
  version: 2;
  exportedAt: number;
  ownerAddress: string;
  count: number;
  timelocks: TimelockRecord[];
  recovery: TimelockRecoveryEntry[];
}

function toRecoveryEntry(t: TimelockRecord): TimelockRecoveryEntry {
  const ownerXOnly = toXOnlyPubkey(t.ordinalsPublicKey).toString("hex");
  return {
    descriptor: buildTimelockDescriptor(t.locktime, ownerXOnly),
    timelockAddress: t.timelockAddress,
    lockTxid: t.lockTxid,
    lockVout: t.lockVout,
    lockedValueSats: t.lockedValueSats,
    locktime: t.locktime,
    locktimeHuman: formatLocktime(t.locktime),
    ownerOrdinalsAddress: t.ordinalsAddress,
    ownerXOnlyPubkey: ownerXOnly,
    internalPubkeyHex: t.internalPubkeyHex,
    timelockScriptHex: t.timelockScriptHex,
    controlBlockHex: t.controlBlockHex,
    leafVersionHex: "0x" + LEAF_VERSION_TAPSCRIPT.toString(16),
    inscriptionId: t.inscriptionId,
    label: t.label,
  };
}

export function buildRecoveryInstructions(entries: TimelockRecoveryEntry[]): string {
  const lines: string[] = [];
  lines.push("LAVA LAMPS TIME LOCK RECOVERY KIT");
  lines.push("=".repeat(64));
  lines.push("");
  lines.push("Keep this file with your wallet seed backup. Anyone holding BOTH");
  lines.push("this file and your wallet seed can spend the locked funds.");
  lines.push("");
  lines.push("WHAT YOU NEED TO SPEND (after the unlock time):");
  lines.push("  1. The private key for your ordinals address (your wallet seed).");
  lines.push("  2. The locktime, script and control block below.");
  lines.push("  3. A wallet or tool that can sign a TAPSCRIPT SCRIPT-PATH spend.");
  lines.push("");
  lines.push("CONSENSUS RULES YOU MUST SATISFY:");
  lines.push("  - The spending transaction nLockTime must be >= the locktime.");
  lines.push("  - Every input nSequence must be 0xFFFFFFFE (NOT 0xFFFFFFFF).");
  lines.push("  - Witness stack: [schnorr signature, script, control block].");
  lines.push("  - Tapscript leaf version: 0xc0.");
  lines.push("  - The script checks the OWNER KEY, not a tweaked key: sign with");
  lines.push("    the UNTWEAKED x-only ordinals key (Unisat: useTweakedSigner=false).");
  lines.push("");
  lines.push("MEDIAN TIME PAST: nodes compare against the median timestamp of the");
  lines.push("last 11 blocks, which can lag wall clock by up to ~2 hours. If a");
  lines.push("broadcast is rejected as non-final, wait and retry.");
  lines.push("");
  lines.push("32-BIT LIMIT: nLockTime is a uint32. Nothing beyond 2106-02-07 can");
  lines.push("ever be unlocked. Very long locks also depend on wallet software");
  lines.push("still supporting tapscript signing decades from now; test recovery");
  lines.push("early rather than trusting a multi-decade lock.");
  lines.push("");
  lines.push("INDEPENDENT RECOVERY WITH BITCOIN CORE:");
  lines.push("  1. Import the descriptor into a descriptor wallet that holds the");
  lines.push("     owner private key (replace <XONLY> with your key if needed):");
  lines.push("       bitcoin-cli importdescriptors '[{\"desc\":\"<DESCRIPTOR>\",\"timestamp\":\"now\",\"active\":false}]'");
  lines.push("  2. Create a spend of the locked UTXO to a fresh address:");
  lines.push("       bitcoin-cli walletcreatefundedpsbt '[]' '[{\"<FRESH_ADDRESS>\":0.0001}]' <LOCKTIME> '{\"fee_rate\":1}'");
  lines.push("  3. Sign, finalize and broadcast:");
  lines.push("       bitcoin-cli walletprocesspsbt <PSBT>");
  lines.push("       bitcoin-cli finalizepsbt <PSBT>");
  lines.push("       bitcoin-cli sendrawtransaction <HEX>");
  lines.push("  Core understands after() in miniscript and sets nLockTime for you.");
  lines.push("  Liana also supports taproot miniscript vaults.");
  lines.push("");
  lines.push("VERIFY BEFORE YOU NEED IT:");
  lines.push("  Rebuild the address from the descriptor and compare it with the");
  lines.push("  address in this kit. If they differ, stop and investigate.");
  lines.push("");
  lines.push("WARNING: Without the owner private key these funds are locked");
  lines.push("FOREVER. This kit cannot recover a lost key.");
  lines.push("");
  lines.push("=".repeat(64));

  entries.forEach((e, i) => {
    lines.push("");
    lines.push(`TIMELOCK #${i + 1}${e.label ? " — " + e.label : ""}`);
    lines.push("-".repeat(64));
    lines.push(`  ADDRESS:          ${e.timelockAddress}`);
    lines.push(`  LOCK OUTPOINT:    ${e.lockTxid}:${e.lockVout}`);
    lines.push(`  LOCKED VALUE:     ${e.lockedValueSats} sats`);
    lines.push(`  LOCKTIME:         ${e.locktime} (${e.locktimeHuman})`);
    lines.push(`  DESCRIPTOR:       ${e.descriptor}`);
    lines.push(`  SCRIPT HEX:       ${e.timelockScriptHex}`);
    lines.push(`  CONTROL BLOCK:    ${e.controlBlockHex}`);
    lines.push(`  INTERNAL KEY:     ${e.internalPubkeyHex}`);
    lines.push(`  OWNER X-ONLY KEY: ${e.ownerXOnlyPubkey}`);
    lines.push(`  OWNER ADDRESS:    ${e.ownerOrdinalsAddress}`);
    if (e.inscriptionId) lines.push(`  INSCRIPTION:      ${e.inscriptionId}`);
  });

  lines.push("");
  return lines.join("\n");
}

function download(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Download the full JSON backup plus the human-readable recovery sheet.
 */
export function exportTimelocksBackup(
  ownerAddress: string,
  timelocks: TimelockRecord[]
): void {
  if (typeof window === "undefined") return;

  const recovery = timelocks.map(toRecoveryEntry);
  const backup: TimelockBackupFile = {
    format: "lava-marketplace-timelocks",
    version: 2,
    exportedAt: Math.floor(Date.now() / 1000),
    ownerAddress,
    count: timelocks.length,
    timelocks,
    recovery,
  };

  const exportedDate = new Date().toISOString().slice(0, 10);
  const safeAddress = ownerAddress.slice(0, 12);

  download(
    `lava-timelocks-${safeAddress}-${exportedDate}.json`,
    JSON.stringify(backup, null, 2),
    "application/json"
  );
  download(
    `lava-timelocks-RECOVERY-${safeAddress}-${exportedDate}.txt`,
    buildRecoveryInstructions(recovery),
    "text/plain"
  );
}

/**
 * Download a recovery kit for a single timelock.
 */
export function exportTimelockRecoveryKit(timelock: TimelockRecord): void {
  if (typeof window === "undefined") return;
  const entry = toRecoveryEntry(timelock);
  const date = new Date().toISOString().slice(0, 10);
  download(
    `lava-timelock-recovery-${timelock.lockTxid.slice(0, 8)}-${date}.txt`,
    buildRecoveryInstructions([entry]),
    "text/plain"
  );
  download(
    `lava-timelock-recovery-${timelock.lockTxid.slice(0, 8)}-${date}.json`,
    JSON.stringify(entry, null, 2),
    "application/json"
  );
}
