import { Buffer } from "buffer";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import { DUST_LIMIT, TIMELOCK_SEQUENCE } from "@/utils/constants";
import { witnessStackToScriptWitness } from "./unlock-timelock";
import { isLocktimeExpired, formatLocktime } from "./timelock-script";

bitcoin.initEccLib(ecc);

/**
 * Guided UNVAULT: spend an inscription out of a P2WSH vault.
 *
 * SIMPLE   : witness [preimage, script]. No signature at all - the raw
 *            transaction is built and broadcast directly.
 * STANDARD : witness [signature, preimage, 1, script] before the emergency
 *            exit date; witness [signature, <empty>, script] after it, with
 *            nLockTime = locktime and nSequence = 0xFFFFFFFE.
 *            Requires a wallet that can sign a P2WSH witness script.
 */

export interface VaultExitUtxo {
  txid: string;
  vout: number;
  value: number;
  /** Inscription sat offset inside the vault output */
  offset: number;
  inscriptionId?: string;
}

export interface VaultExitParams {
  mode: "simple" | "standard";
  witnessScriptHex: string;
  preimageHex: string;
  vaultUtxo: VaultExitUtxo;
  destinationAddress: string;
  feeRateSatVb: number;
  recoveryLocktime?: number;
  /** Use the timelocked emergency-exit branch (STANDARD only, after locktime) */
  emergency?: boolean;
  /** Current block height, used to validate block-height locktimes */
  currentBlockHeight?: number | null;
}

export interface VaultExitEstimate {
  estimatedVbytes: number;
  minerFeeSats: number;
  destinationValueSats: number;
  emergency: boolean;
}

export interface VaultExitResult extends VaultExitEstimate {
  /** Present for SIMPLE exits (already signed by the hash preimage) */
  rawTxHex?: string;
  /** Present for STANDARD exits (needs a wallet signature) */
  psbtBase64?: string;
  requiresSignature: boolean;
  witnessPreview: string[];
}

export interface SignedVaultExitResult {
  rawTxHex: string;
  txid: string;
}

function destinationScript(address: string): Buffer {
  return Buffer.from(
    bitcoin.address.toOutputScript(address, bitcoin.networks.bitcoin)
  );
}

function estimateVsize(
  scriptLength: number,
  destinationScriptLength: number,
  params: { mode: "simple" | "standard"; emergency: boolean }
): number {
  // Base tx: version(4) + vin count(1) + input(41) + vout count(1) + output(8+1+len) + locktime(4)
  const base = 4 + 1 + 41 + 1 + (8 + 1 + destinationScriptLength) + 4;

  let witnessItemsLengths: number[];
  if (params.mode === "simple") {
    witnessItemsLengths = [32, scriptLength]; // preimage, script
  } else if (params.emergency) {
    witnessItemsLengths = [64, 0, scriptLength]; // sig, empty (false), script
  } else {
    witnessItemsLengths = [64, 32, 1, scriptLength]; // sig, preimage, 1, script
  }

  // witness bytes: count (1) + per item (len varint (1 for <253) + len)
  const witnessBytes =
    1 + witnessItemsLengths.reduce((sum, len) => sum + 1 + len, 0);

  const weight = base * 4 + witnessBytes;
  return Math.ceil(weight / 4);
}

/**
 * Estimate fee and destination value without building a transaction.
 */
export function estimateVaultExit(params: VaultExitParams): VaultExitEstimate {
  const script = Buffer.from(params.witnessScriptHex, "hex");
  const outScript = destinationScript(params.destinationAddress);
  const emergency = params.mode === "standard" && params.emergency === true;
  const estimatedVbytes = estimateVsize(script.length, outScript.length, {
    mode: params.mode,
    emergency,
  });
  const minerFeeSats = Math.ceil(estimatedVbytes * params.feeRateSatVb);
  const destinationValueSats = params.vaultUtxo.value - minerFeeSats;
  return { estimatedVbytes, minerFeeSats, destinationValueSats, emergency };
}

function assertSafeExit(params: VaultExitParams, estimate: VaultExitEstimate): void {
  if (Buffer.from(params.preimageHex, "hex").length !== 32) {
    throw new Error("Vault preimage must be 32 bytes");
  }

  if (estimate.destinationValueSats < DUST_LIMIT) {
    throw new Error(
      `Vault value is too small: ${params.vaultUtxo.value} sats minus fee ${estimate.minerFeeSats} sats is below dust (${DUST_LIMIT})`
    );
  }

  // The inscription sat must stay inside the destination output.
  if (params.vaultUtxo.offset >= estimate.destinationValueSats) {
    throw new Error(
      "The fee would leave the inscription sat outside the destination output. Lower the fee rate."
    );
  }

  if (params.vaultUtxo.offset >= params.vaultUtxo.value) {
    throw new Error("Inscription offset is outside the vault UTXO");
  }

  if (estimate.emergency) {
    if (!params.recoveryLocktime) throw new Error("Emergency exit requires the recovery locktime");
    if (!isLocktimeExpired(params.recoveryLocktime, params.currentBlockHeight ?? 0)) {
      throw new Error(
        `Emergency exit is not available until ${formatLocktime(params.recoveryLocktime)}`
      );
    }
  }
}

/**
 * Build the exit. SIMPLE returns a signed raw transaction; STANDARD returns a
 * PSBT that the owner must sign.
 */
export function buildVaultExit(params: VaultExitParams): VaultExitResult {
  const estimate = estimateVaultExit(params);
  assertSafeExit(params, estimate);

  const preimage = Buffer.from(params.preimageHex, "hex");
  const script = Buffer.from(params.witnessScriptHex, "hex");
  const outScript = destinationScript(params.destinationAddress);
  const inputHash = Buffer.from(params.vaultUtxo.txid, "hex").reverse();
  const network = bitcoin.networks.bitcoin;

  if (params.mode === "simple") {
    const tx = new bitcoin.Transaction();
    tx.version = 2;
    tx.addInput(inputHash, params.vaultUtxo.vout, 0xffffffff);
    tx.addOutput(outScript, BigInt(estimate.destinationValueSats));
    tx.setWitness(0, [preimage, script]);
    return {
      ...estimate,
      rawTxHex: tx.toHex(),
      requiresSignature: false,
      witnessPreview: [preimage.toString("hex"), script.toString("hex")],
    };
  }

  const psbt = new bitcoin.Psbt({ network });
  if (estimate.emergency) {
    psbt.setLocktime(params.recoveryLocktime!);
  }
  psbt.addInput({
    hash: params.vaultUtxo.txid,
    index: params.vaultUtxo.vout,
    witnessUtxo: {
      script: bitcoin.payments.p2wsh({
        redeem: { output: script, network },
        network,
      }).output!,
      value: BigInt(params.vaultUtxo.value),
    },
    witnessScript: script,
    sequence: estimate.emergency ? TIMELOCK_SEQUENCE : 0xffffffff,
  });
  psbt.addOutput({
    address: params.destinationAddress,
    value: BigInt(estimate.destinationValueSats),
  });

  return {
    ...estimate,
    psbtBase64: psbt.toBase64(),
    requiresSignature: true,
    witnessPreview: estimate.emergency
      ? ["<signature>", "<empty OP_FALSE>", script.toString("hex")]
      : ["<signature>", preimage.toString("hex"), "01", script.toString("hex")],
  };
}

/**
 * Parse a recovery card text (or a bare preimage hex) into its fields.
 */
export interface RecoveryCardData {
  vaultAddress?: string;
  mode?: "simple" | "standard";
  preimageHex?: string;
  commitmentHex?: string;
  scriptHash?: string;
  locktime?: number;
  shares: string[];
}

export function parseRecoveryCard(text: string): RecoveryCardData {
  const result: RecoveryCardData = { shares: [] };
  const lines = text.split(/\r?\n/);

  for (const line of lines) {
    const match = line.match(/^\s*([A-Z][A-Z0-9 -]*?):\s*(.+?)\s*$/);
    if (match) {
      const key = match[1].trim().toUpperCase();
      const value = match[2].trim();
      if (key === "VAULT ADDRESS") result.vaultAddress = value;
      else if (key === "MODE") {
        const v = value.toLowerCase();
        if (v === "simple" || v === "standard") result.mode = v;
      } else if (key === "PREIMAGE HEX") result.preimageHex = value.toLowerCase();
      else if (key === "PREIMAGE COMMIT") result.commitmentHex = value.toLowerCase();
      else if (key === "SCRIPT HASH") result.scriptHash = value.toLowerCase();
      else if (key === "EXIT LOCKTIME") {
        const n = parseInt(value, 10);
        if (Number.isFinite(n)) result.locktime = n;
      }
    }

    // Numbered SLIP-39 shares: "  1. word word ..."
    const share = line.match(/^\s*\d+\.\s+((?:[a-z]+\s+){19,}[a-z]+)\s*$/);
    if (share) result.shares.push(share[1].trim());
  }

  // A bare 64-char hex string is accepted as the preimage.
  const bare = text.trim().match(/^[0-9a-fA-F]{64}$/);
  if (bare && !result.preimageHex) result.preimageHex = bare[0].toLowerCase();

  return result;
}

/**
 * Finalize a STANDARD vault exit PSBT after the wallet signed it.
 * `psbt.data.inputs[0].partialSig` holds the ECDSA signature for P2WSH.
 */
export function finalizeVaultExit(
  psbtBase64: string,
  options: { mode: "simple" | "standard"; preimageHex: string; emergency?: boolean }
): SignedVaultExitResult {
  const network = bitcoin.networks.bitcoin;
  const psbt = bitcoin.Psbt.fromBase64(psbtBase64, { network });
  const input = psbt.data.inputs[0];
  if (!input) throw new Error("Exit PSBT has no input");

  const script = input.witnessScript
    ? Buffer.from(input.witnessScript)
    : null;
  if (!script) throw new Error("Exit PSBT input has no witnessScript");

  if (options.mode === "simple") {
    const witness = [Buffer.from(options.preimageHex, "hex"), script];
    psbt.updateInput(0, { finalScriptWitness: witnessStackToScriptWitness(witness) });
  } else {
    const sig = input.partialSig?.[0]?.signature;
    if (!sig) {
      throw new Error(
        "No signature found in the signed PSBT. Your wallet may not support signing P2WSH scripts."
      );
    }
    const witness = options.emergency
      ? [Buffer.from(sig), Buffer.alloc(0), script]
      : [Buffer.from(sig), Buffer.from(options.preimageHex, "hex"), Buffer.from([0x01]), script];
    psbt.updateInput(0, { finalScriptWitness: witnessStackToScriptWitness(witness) });
  }

  const tx = psbt.extractTransaction();
  return { rawTxHex: tx.toHex(), txid: tx.getId() };
}
