import { Buffer } from "buffer";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";

// bitcoinjs-lib needs the ECC backend for taproot/keys utilities
bitcoin.initEccLib(ecc);

/**
 * P2WSH Quantum Vault scripts.
 *
 * Only the SHA-256 of the witness script is published on-chain (a bc1q
 * output), so no elliptic-curve public key is exposed while the vault is
 * unspent. This is the long-exposure-safe option available before BIP-360.
 *
 * SIMPLE   : SHA256(preimage) EQUAL
 *            Pure hash lock. No signature at all; the preimage is the key.
 *            Cheapest to spend but front-runnable once the preimage is
 *            broadcast, so it should be submitted through a private relay.
 *
 * STANDARD : IF SHA256(preimage) EQUALVERIFY <owner> CHECKSIG
 *            ELSE <locktime> CLTV DROP <owner> CHECKSIG ENDIF
 *            Hybrid: preimage plus owner signature, with a timelocked
 *            emergency exit for the owner key.
 */

export type VaultMode = "simple" | "standard";

export interface VaultScriptParams {
  mode: VaultMode;
  /** 32-byte hash preimage. Generate from physical entropy. */
  preimage: Buffer;
  /** Owner compressed public key (33 bytes) for STANDARD mode. */
  ownerPubkey?: Buffer;
  /** Emergency-exit locktime (block height or unix timestamp) for STANDARD mode. */
  recoveryLocktime?: number;
}

export interface VaultScriptResult {
  mode: VaultMode;
  /** P2WSH address (bc1q...) */
  address: string;
  /** scriptPubKey hex of the vault output */
  outputScriptHex: string;
  /** Witness script hex (the "vault script") */
  witnessScriptHex: string;
  /** SHA-256 of the witness script (the on-chain commitment) */
  witnessScriptHash: string;
  /** Portable descriptor, e.g. wsh(sha256(H)) */
  descriptor: string;
  /** SHA-256 commitment of the preimage (used inside the script) */
  preimageCommitmentHex: string;
  /** The preimage, hex. Secret material - export only in the recovery kit. */
  preimageHex: string;
  /** Owner x-only/compressed key info (STANDARD only) */
  ownerPubkeyHex?: string;
  recoveryLocktime?: number;
}

/** Generate a 32-byte preimage from the platform CSPRNG. */
export function generateVaultPreimage(): Buffer {
  const bytes = new Uint8Array(32);
  if (typeof globalThis.crypto?.getRandomValues !== "function") {
    throw new Error("No secure random source available");
  }
  globalThis.crypto.getRandomValues(bytes);
  return Buffer.from(bytes);
}

/** SHA-256 commitment of a preimage. */
export function commitmentFor(preimage: Buffer): Buffer {
  return Buffer.from(bitcoin.crypto.sha256(preimage));
}

/**
 * Build a vault witness script and its P2WSH address.
 */
export function buildVaultScript(params: VaultScriptParams): VaultScriptResult {
  if (params.preimage.length !== 32) {
    throw new Error("Vault preimage must be 32 bytes");
  }

  const commitment = commitmentFor(params.preimage);
  const network = bitcoin.networks.bitcoin;
  let script: Buffer;
  let descriptor: string;

  if (params.mode === "simple") {
    script = Buffer.from(
      bitcoin.script.compile([
        bitcoin.opcodes.OP_SHA256,
        commitment,
        bitcoin.opcodes.OP_EQUAL,
      ])
    );
    descriptor = `wsh(sha256(${commitment.toString("hex")}))`;
  } else {
    if (!params.ownerPubkey || params.ownerPubkey.length !== 33) {
      throw new Error("STANDARD vault requires a 33-byte compressed owner pubkey");
    }
    if (!params.recoveryLocktime || params.recoveryLocktime <= 0) {
      throw new Error("STANDARD vault requires a positive recovery locktime");
    }

    script = Buffer.from(
      bitcoin.script.compile([
        bitcoin.opcodes.OP_IF,
        bitcoin.opcodes.OP_SHA256,
        commitment,
        bitcoin.opcodes.OP_EQUALVERIFY,
        params.ownerPubkey,
        bitcoin.opcodes.OP_CHECKSIG,
        bitcoin.opcodes.OP_ELSE,
        bitcoin.script.number.encode(params.recoveryLocktime),
        bitcoin.opcodes.OP_CHECKLOCKTIMEVERIFY,
        bitcoin.opcodes.OP_DROP,
        params.ownerPubkey,
        bitcoin.opcodes.OP_CHECKSIG,
        bitcoin.opcodes.OP_ENDIF,
      ])
    );
    descriptor =
      `wsh(or_d(and_v(v:sha256(${commitment.toString("hex")}),pk(${params.ownerPubkey.toString(
        "hex"
      )})),and_v(v:after(${params.recoveryLocktime}),pk(${params.ownerPubkey.toString("hex")}))))`;
  }

  const payment = bitcoin.payments.p2wsh({
    redeem: { output: script, network },
    network,
  });

  if (!payment.address || !payment.output) {
    throw new Error("Failed to derive vault P2WSH address");
  }

  return {
    mode: params.mode,
    address: payment.address,
    outputScriptHex: Buffer.from(payment.output).toString("hex"),
    witnessScriptHex: script.toString("hex"),
    witnessScriptHash: Buffer.from(bitcoin.crypto.sha256(script)).toString("hex"),
    descriptor,
    preimageCommitmentHex: commitment.toString("hex"),
    preimageHex: params.preimage.toString("hex"),
    ownerPubkeyHex: params.ownerPubkey?.toString("hex"),
    recoveryLocktime: params.recoveryLocktime,
  };
}

/**
 * Check whether an output script belongs to one of the given vault scripts.
 */
export function isVaultOutput(
  outputScriptHex: string,
  vaultOutputScripts: Set<string>
): boolean {
  return vaultOutputScripts.has(outputScriptHex.toLowerCase());
}

/** Derive the P2WSH address for a witness script hex, or null if invalid. */
export function p2wshAddressForScript(scriptHex: string): string | null {
  try {
    const payment = bitcoin.payments.p2wsh({
      redeem: {
        output: Buffer.from(scriptHex.trim(), "hex"),
        network: bitcoin.networks.bitcoin,
      },
      network: bitcoin.networks.bitcoin,
    });
    return payment.address ?? null;
  } catch {
    return null;
  }
}

/** scriptPubKey hex for an address, or null if invalid. */
export function outputScriptHexForAddress(address: string): string | null {
  try {
    return Buffer.from(
      bitcoin.address.toOutputScript(address, bitcoin.networks.bitcoin)
    ).toString("hex");
  } catch {
    return null;
  }
}

/**
 * Classify a Bitcoin address into its output type.
 */
export function addressType(
  address: string
): "p2tr" | "p2wpkh" | "p2sh" | "p2wsh" | "unknown" {
  try {
    const script = bitcoin.address.toOutputScript(address, bitcoin.networks.bitcoin);
    if (script.length === 34 && script[0] === 0x51) return "p2tr"; // OP_1 <32>
    if (script.length === 22 && script[0] === 0x00) return "p2wpkh"; // OP_0 <20>
    if (script.length === 34 && script[0] === 0x00) return "p2wsh"; // OP_0 <32>
    if (script[0] === 0xa9) return "p2sh";
    return "unknown";
  } catch {
    return "unknown";
  }
}
