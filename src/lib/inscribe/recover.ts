import { Buffer } from "buffer";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import { LEAF_VERSION_TAPSCRIPT } from "@/utils/constants";
import { witnessStackToScriptWitness } from "@/lib/psbt/unlock-timelock";
import { buildTapscriptWitness } from "@/lib/psbt/tapscript-witness";
import { buildInscriptionEnvelope } from "./envelope";

bitcoin.initEccLib(ecc);

/**
 * Recovery of a stranded commit output.
 *
 * A failed mint can leave the commit P2TR output unspent. Its script path is
 * the inscription envelope (which has no signature check), so it can be swept
 * with the tapleaf script and control block alone.
 *
 * Two paths to that script:
 *  - from a legacy pending-mint reveal PSBT (the original data), or
 *  - by reconstructing the deterministic envelope from the owner key, the
 *    delegate ID, the metadata and the optional parent ID.
 */

export interface CommitOutput {
  scriptHex: string;
  valueSats: number;
  address?: string;
}

/** Fetch output 0 of a commit transaction. */
export async function fetchCommitOutput(commitTxid: string): Promise<CommitOutput> {
  const res = await fetch(`https://mempool.space/api/tx/${commitTxid}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Commit transaction not found (HTTP ${res.status})`);
  const tx = await res.json();
  const out = tx.vout?.[0];
  if (!out) throw new Error("Commit transaction has no output 0");
  return {
    scriptHex: String(out.scriptpubkey).toLowerCase(),
    valueSats: Number(out.value),
    address: out.scriptpubkey_address,
  };
}

export interface RecoverCommitResult {
  psbtBase64: string;
  commitAddress: string;
  commitValueSats: number;
  destinationValueSats: number;
  minerFeeSats: number;
  estimatedVbytes: number;
}

function toXOnly(publicKeyHex: string): Buffer {
  const buf = Buffer.from(publicKeyHex, "hex");
  return buf.length === 33 ? buf.subarray(1) : buf;
}

function buildSweepPsbt(params: {
  commitTxid: string;
  commitOutput: CommitOutput;
  script: Buffer;
  controlBlock: Buffer;
  destinationAddress: string;
  feeRateSatVb: number;
}): RecoverCommitResult {
  const network = bitcoin.networks.bitcoin;
  const { commitOutput } = params;

  const witnessBytes = params.script.length + params.controlBlock.length + 8;
  const estimatedVbytes = Math.ceil(10.5 + 41 + witnessBytes / 4 + 43);
  const minerFeeSats = Math.ceil(estimatedVbytes * params.feeRateSatVb);
  const destinationValueSats = commitOutput.valueSats - minerFeeSats;

  if (destinationValueSats < 330) {
    throw new Error("Commit value is too small to sweep after the miner fee");
  }

  const psbt = new bitcoin.Psbt({ network });
  psbt.addInput({
    hash: params.commitTxid,
    index: 0,
    witnessUtxo: {
      script: Buffer.from(commitOutput.scriptHex, "hex"),
      value: BigInt(commitOutput.valueSats),
    },
    tapLeafScript: [
      {
        leafVersion: LEAF_VERSION_TAPSCRIPT,
        script: params.script,
        controlBlock: params.controlBlock,
      },
    ],
  });
  psbt.addOutput({ address: params.destinationAddress, value: BigInt(destinationValueSats) });

  return {
    psbtBase64: psbt.toBase64(),
    commitAddress: commitOutput.address ?? "",
    commitValueSats: commitOutput.valueSats,
    destinationValueSats,
    minerFeeSats,
    estimatedVbytes,
  };
}

export interface RecoverCommitParams {
  commitTxid: string;
  /** Base64 reveal PSBT saved by the old mint flow */
  legacyRevealPsbtBase64: string;
  destinationAddress: string;
  feeRateSatVb: number;
  /** For offline tests; fetched from mempool.space when omitted */
  commitOutput?: CommitOutput;
}

/** Recover using the legacy reveal PSBT (original pending-mint record). */
export async function buildCommitRecoveryPsbt(
  params: RecoverCommitParams
): Promise<RecoverCommitResult> {
  const network = bitcoin.networks.bitcoin;
  const legacy = bitcoin.Psbt.fromBase64(params.legacyRevealPsbtBase64, { network });
  const input = legacy.data.inputs[0];

  if (!input.witnessUtxo) throw new Error("Legacy PSBT has no commit witness UTXO");
  if (!input.tapLeafScript || input.tapLeafScript.length === 0) {
    throw new Error("Legacy PSBT has no commit tapleaf script");
  }

  const actual = params.commitOutput ?? (await fetchCommitOutput(params.commitTxid));
  const expectedScript = Buffer.from(input.witnessUtxo.script).toString("hex").toLowerCase();
  const expectedValue = Number(input.witnessUtxo.value);

  if (expectedScript !== actual.scriptHex.toLowerCase()) {
    throw new Error("Commit script does not match the legacy PSBT. Recovery aborted.");
  }
  if (expectedValue !== actual.valueSats) {
    throw new Error(
      `Commit value ${actual.valueSats} does not match the legacy PSBT (${expectedValue}). Recovery aborted.`
    );
  }

  const leaf = input.tapLeafScript[0];
  return buildSweepPsbt({
    commitTxid: params.commitTxid,
    commitOutput: actual,
    script: Buffer.from(leaf.script),
    controlBlock: Buffer.from(leaf.controlBlock),
    destinationAddress: params.destinationAddress,
    feeRateSatVb: params.feeRateSatVb,
  });
}

export interface EnvelopeCommitParams {
  ordinalsPublicKey: string;
  delegateInscriptionId: string;
  metadata: unknown;
  parentInscriptionId?: string;
}

export interface DerivedCommit {
  address: string;
  outputScriptHex: string;
  script: Buffer;
  controlBlock: Buffer;
}

/** Deterministically derive the commit P2TR for a given envelope. */
export function deriveCommitForEnvelope(params: EnvelopeCommitParams): DerivedCommit {
  const envelope = buildInscriptionEnvelope({
    delegateInscriptionId: params.delegateInscriptionId,
    parentInscriptionIds: params.parentInscriptionId
      ? [params.parentInscriptionId]
      : undefined,
    metadata: params.metadata,
  });

  const payment = bitcoin.payments.p2tr({
    internalPubkey: toXOnly(params.ordinalsPublicKey),
    scriptTree: { output: envelope },
    redeem: { output: envelope, redeemVersion: LEAF_VERSION_TAPSCRIPT },
    network: bitcoin.networks.bitcoin,
  });

  if (!payment.address || !payment.output || !payment.witness) {
    throw new Error("Failed to derive commit address");
  }

  return {
    address: payment.address,
    outputScriptHex: Buffer.from(payment.output).toString("hex"),
    script: envelope,
    controlBlock: Buffer.from(payment.witness[payment.witness.length - 1]),
  };
}

export interface ParentMatchResult {
  matched: boolean;
  parentInscriptionId?: string;
  tried: number;
  commitAddress: string;
}

/**
 * Try to reconstruct which parent (if any) produced a commit output.
 * Candidates are tested in order; "no parent" is tested first.
 */
export async function findParentForCommit(params: {
  commitTxid: string;
  ordinalsPublicKey: string;
  delegateInscriptionId: string;
  metadata: unknown;
  candidateParentIds: string[];
  commitOutput?: CommitOutput;
}): Promise<ParentMatchResult> {
  const actual = params.commitOutput ?? (await fetchCommitOutput(params.commitTxid));
  const candidates: (string | undefined)[] = [
    undefined,
    ...params.candidateParentIds.filter((id, i, all) => all.indexOf(id) === i),
  ];

  for (let i = 0; i < candidates.length; i++) {
    const parent = candidates[i];
    try {
      const derived = deriveCommitForEnvelope({
        ordinalsPublicKey: params.ordinalsPublicKey,
        delegateInscriptionId: params.delegateInscriptionId,
        metadata: params.metadata,
        parentInscriptionId: parent,
      });
      if (derived.outputScriptHex === actual.scriptHex.toLowerCase()) {
        return {
          matched: true,
          parentInscriptionId: parent,
          tried: i + 1,
          commitAddress: actual.address ?? derived.address,
        };
      }
    } catch {
      // try the next candidate
    }
  }

  return {
    matched: false,
    tried: candidates.length,
    commitAddress: actual.address ?? "",
  };
}

/** Recover by reconstructing the envelope (used when the legacy record is gone). */
export async function buildCommitRecoveryFromEnvelope(params: {
  commitTxid: string;
  ordinalsPublicKey: string;
  delegateInscriptionId: string;
  metadata: unknown;
  parentInscriptionId?: string;
  destinationAddress: string;
  feeRateSatVb: number;
  commitOutput?: CommitOutput;
}): Promise<RecoverCommitResult> {
  const actual = params.commitOutput ?? (await fetchCommitOutput(params.commitTxid));
  const derived = deriveCommitForEnvelope(params);

  if (derived.outputScriptHex !== actual.scriptHex.toLowerCase()) {
    throw new Error(
      "The reconstructed vault script does not match this commit output. " +
        "The parent or metadata used at mint time was different."
    );
  }

  return buildSweepPsbt({
    commitTxid: params.commitTxid,
    commitOutput: actual,
    script: derived.script,
    controlBlock: derived.controlBlock,
    destinationAddress: params.destinationAddress,
    feeRateSatVb: params.feeRateSatVb,
  });
}

/** Finalize the sweep (no signature needed) and return the raw transaction hex. */
export function finalizeCommitRecovery(psbtBase64: string): string {
  const network = bitcoin.networks.bitcoin;
  const psbt = bitcoin.Psbt.fromBase64(psbtBase64, { network });

  psbt.finalizeTaprootInput(0, undefined, (_inputIndex, input) => {
    const leaf = input.tapLeafScript && input.tapLeafScript[0];
    if (!leaf) throw new Error("Missing tapleaf script on commit input");
    const signature =
      input.tapScriptSig && input.tapScriptSig.length > 0
        ? Buffer.from(input.tapScriptSig[0].signature)
        : undefined;
    return {
      finalScriptWitness: witnessStackToScriptWitness(
        buildTapscriptWitness(Buffer.from(leaf.script), Buffer.from(leaf.controlBlock), signature)
      ),
    };
  });

  return psbt.extractTransaction().toHex();
}

/** Bitcoin compactSize encoding. */
function compactSize(n: number): Buffer {
  if (n < 0xfd) return Buffer.from([n]);
  if (n <= 0xffff) {
    const b = Buffer.alloc(3);
    b[0] = 0xfd;
    b.writeUInt16LE(n, 1);
    return b;
  }
  const b = Buffer.alloc(5);
  b[0] = 0xfe;
  b.writeUInt32LE(n, 1);
  return b;
}

/** Merkle root for a single-leaf tapscript tree (= the tapleaf hash). */
export function tapleafMerkleRoot(script: Buffer): Buffer {
  return Buffer.from(
    bitcoin.crypto.taggedHash(
      "TapLeaf",
      Buffer.concat([Buffer.from([LEAF_VERSION_TAPSCRIPT]), compactSize(script.length), script])
    )
  );
}

/**
 * Build a KEY-PATH sweep PSBT. This is the only signing route many wallets
 * (including Xverse) may support: the input carries tapInternalKey and
 * tapMerkleRoot so the wallet can derive the tweaked key.
 */
export async function buildKeyPathSweepPsbt(params: {
  commitTxid: string;
  ordinalsPublicKey: string;
  delegateInscriptionId: string;
  metadata: unknown;
  parentInscriptionId?: string;
  destinationAddress: string;
  feeRateSatVb: number;
  commitOutput?: CommitOutput;
}): Promise<RecoverCommitResult> {
  const actual = params.commitOutput ?? (await fetchCommitOutput(params.commitTxid));
  const derived = deriveCommitForEnvelope(params);

  if (derived.outputScriptHex !== actual.scriptHex.toLowerCase()) {
    throw new Error("The reconstructed vault script does not match this commit output.");
  }

  const merkleRoot = tapleafMerkleRoot(derived.script);
  const estimatedVbytes = Math.ceil(10.5 + 57.5 + 43); // key-path input + output
  const minerFeeSats = Math.ceil(estimatedVbytes * params.feeRateSatVb);
  const destinationValueSats = actual.valueSats - minerFeeSats;

  if (destinationValueSats < 330) {
    throw new Error("Commit value is too small to sweep after the miner fee");
  }

  const psbt = new bitcoin.Psbt({ network: bitcoin.networks.bitcoin });
  psbt.addInput({
    hash: params.commitTxid,
    index: 0,
    witnessUtxo: {
      script: Buffer.from(actual.scriptHex, "hex"),
      value: BigInt(actual.valueSats),
    },
    tapInternalKey: toXOnly(params.ordinalsPublicKey),
    tapMerkleRoot: merkleRoot,
  });
  psbt.addOutput({ address: params.destinationAddress, value: BigInt(destinationValueSats) });

  return {
    psbtBase64: psbt.toBase64(),
    commitAddress: actual.address ?? derived.address,
    commitValueSats: actual.valueSats,
    destinationValueSats,
    minerFeeSats,
    estimatedVbytes,
  };
}

/** Finalize a key-path sweep after the wallet added tapKeySig. */
export function finalizeKeyPathSweep(psbtBase64: string): string {
  const psbt = bitcoin.Psbt.fromBase64(psbtBase64, { network: bitcoin.networks.bitcoin });
  psbt.finalizeInput(0);
  return psbt.extractTransaction().toHex();
}
