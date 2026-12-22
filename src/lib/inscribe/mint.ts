import { Buffer } from "buffer";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import { DUST_LIMIT, LEAF_VERSION_TAPSCRIPT } from "@/utils/constants";
import {
  addPaymentInput,
  getClassifiedUtxos,
  getOutputScript,
  getPaymentInputType,
  selectUtxos,
} from "@/lib/psbt/utxo";
import { estimateTransactionVsize } from "@/lib/psbt/fee-calculator";
import { validateInscriptionTransfer, type TransactionOutput } from "@/lib/psbt/validate";
import { witnessStackToScriptWitness } from "@/lib/psbt/unlock-timelock";
import { buildTapscriptWitness } from "@/lib/psbt/tapscript-witness";
import { buildInscriptionEnvelope } from "./envelope";

bitcoin.initEccLib(ecc);

/**
 * Delegate mint PSBTs (commit + reveal).
 *
 * Commit tx:  wallet UTXOs -> P2TR commit address (internal key = ordinals key,
 *             script tree = inscription envelope)
 * Reveal tx:  commit input (script path, no signature) + optional parent input
 *             (key path, wallet-signed)
 *             -> parent back to owner (exact value, if used)
 *             -> child inscription (postage)
 *             -> artist payment
 *
 * The reveal has no change: the commit value is exactly postage + artist fee
 * + reveal miner fee.
 */

export interface MintParent {
  inscriptionId: string;
  txid: string;
  vout: number;
  value: number;
  offset: number;
}

export interface CreateMintParams {
  /** Inscription whose content the child delegates to */
  delegateInscriptionId: string;
  /** Optional parent inscription (must be spent in the reveal) */
  parent?: MintParent;
  /** CBOR metadata, e.g. { collection: "Wall of Entropy", edition: 7 } */
  metadata: unknown;

  ordinalsAddress: string;
  ordinalsPublicKey: string;
  paymentAddress: string;
  paymentPublicKey: string;
  artistAddress: string;

  postageSats: number;
  artistFeeSats: number;
  feeRateSatVb: number;
  /**
   * Require the owner's signature in the commit leaf (default true).
   * Set false for Xverse compatibility: Xverse cannot script-path sign with
   * the untweaked key, so the leaf must be a bare envelope. The commit output
   * is then a bearer output during the reveal window - reveal immediately.
   */
  requireCommitSignature?: boolean;
  /**
   * Actual commit txid (from the wallet broadcast). Wallets may alter
   * sequence/locktime while signing, so the unsigned-PSBT txid can differ.
   * Always pass this after the commit is broadcast.
   */
  commitTxidOverride?: string;
}

export interface MintSignInput {
  address: string;
  index: number;
  useTweakedSigner: boolean;
}

export interface CreateMintResult {
  commitPsbtBase64: string;
  commitSignInputs: MintSignInput[];
  revealPsbtBase64: string;
  revealSignInputs: MintSignInput[];
  commitAddress: string;
  commitValueSats: number;
  commitMinerFeeSats: number;
  revealMinerFeeSats: number;
  envelopeScriptHex: string;
  controlBlockHex: string;
  parentOutputIndex: number | null;
  childOutputIndex: number;
}

function toXOnly(publicKeyHex: string): Buffer {
  const buf = Buffer.from(publicKeyHex, "hex");
  return buf.length === 33 ? buf.subarray(1) : buf;
}

/**
 * txid of a PSBT's unsigned transaction. SegWit witnesses do not affect the
 * txid, so this equals the final txid.
 */
export function psbtUnsignedTxid(psbt: bitcoin.Psbt): string {
  const tx = new bitcoin.Transaction();
  tx.version = psbt.version;
  tx.locktime = psbt.locktime;
  for (const input of psbt.txInputs) {
    tx.addInput(Buffer.from(input.hash), input.index, input.sequence);
  }
  for (const output of psbt.txOutputs) {
    tx.addOutput(output.script, output.value);
  }
  return tx.getId();
}

/** Estimated reveal vsize for the envelope and optional parent input. */
function estimateRevealVsize(envelopeLength: number, hasParent: boolean): number {
  const commitInputVbytes = 41 + Math.ceil((envelopeLength + 40) / 4);
  const parentInputVbytes = hasParent ? 57.5 : 0;
  const outputCount = hasParent ? 3 : 2; // parent (opt) + child + artist
  return Math.ceil(10.5 + commitInputVbytes + parentInputVbytes + outputCount * 43);
}

export async function createMintPsbts(params: CreateMintParams): Promise<CreateMintResult> {
  if (!params.delegateInscriptionId) {
    throw new Error("Delegate inscription ID is required");
  }
  if (params.postageSats < DUST_LIMIT) {
    throw new Error(`Postage must be at least ${DUST_LIMIT} sats`);
  }

  const network = bitcoin.networks.bitcoin;
  const envelope = buildInscriptionEnvelope({
    delegateInscriptionId: params.delegateInscriptionId,
    parentInscriptionIds: params.parent ? [params.parent.inscriptionId] : undefined,
    metadata: params.metadata,
  });

  // --- Commit address: P2TR(internal key = owner key, script = owner CHECKSIG + envelope)
  // The signature check stops anyone who sees the script in the mempool from
  // sweeping the commit with a higher-fee double spend.
  const internalPubkey = toXOnly(params.ordinalsPublicKey);
  const requireCommitSignature = params.requireCommitSignature !== false;
  const commitScript = requireCommitSignature
    ? Buffer.concat([
        Buffer.from([0x20]), // push 32-byte x-only pubkey
        internalPubkey,
        Buffer.from([0xac]), // OP_CHECKSIG
        envelope,
      ])
    : envelope;
  const scriptTree = { output: commitScript };
  const redeem = { output: commitScript, redeemVersion: LEAF_VERSION_TAPSCRIPT };
  const commitPayment = bitcoin.payments.p2tr({
    internalPubkey,
    scriptTree,
    redeem,
    network,
  });
  if (!commitPayment.address || !commitPayment.output || !commitPayment.witness) {
    throw new Error("Failed to derive commit address");
  }
  const commitAddress = commitPayment.address;
  const controlBlock = Buffer.from(commitPayment.witness[commitPayment.witness.length - 1]);

  // --- Reveal fee and commit value
  const revealVsize = estimateRevealVsize(envelope.length, !!params.parent);
  const revealMinerFee = Math.ceil(revealVsize * params.feeRateSatVb);
  const commitValue = params.postageSats + params.artistFeeSats + revealMinerFee;

  // --- Commit PSBT
  const commitPsbt = new bitcoin.Psbt({ network });
  const paymentInputType = getPaymentInputType(params.paymentAddress);
  const commitSignInputs: MintSignInput[] = [];

  const initialCommitVsize = estimateTransactionVsize(
    paymentInputType === "taproot" ? 1 : 0,
    paymentInputType === "segwit" ? 1 : 0,
    2, // commit output + change
    0,
    paymentInputType === "p2sh-p2wpkh" ? 1 : 0
  );
  const initialCommitFee = Math.ceil(initialCommitVsize * params.feeRateSatVb);

  const { cardinalUtxos } = await getClassifiedUtxos(params.paymentAddress);
  const selected = selectUtxos(cardinalUtxos, commitValue + initialCommitFee);

  const commitVsize = estimateTransactionVsize(
    paymentInputType === "taproot" ? selected.selected.length : 0,
    paymentInputType === "segwit" ? selected.selected.length : 0,
    2,
    0,
    paymentInputType === "p2sh-p2wpkh" ? selected.selected.length : 0
  );
  const commitMinerFee = Math.ceil(commitVsize * params.feeRateSatVb);

  if (selected.totalValue < commitValue + commitMinerFee) {
    throw new Error("Insufficient funds for commit transaction");
  }

  for (const utxo of selected.selected) {
    const outputInfo = await getOutputScript(utxo.txid, utxo.vout);
    const idx = addPaymentInput(
      commitPsbt,
      utxo.txid,
      utxo.vout,
      outputInfo.scriptpubkey,
      utxo.satoshi,
      params.paymentPublicKey,
      paymentInputType
    );
    commitSignInputs.push({ address: params.paymentAddress, index: idx, useTweakedSigner: true });
  }

  commitPsbt.addOutput({ address: commitAddress, value: BigInt(commitValue) });
  const commitChange = selected.totalValue - commitValue - commitMinerFee;
  if (commitChange >= DUST_LIMIT) {
    commitPsbt.addOutput({ address: params.paymentAddress, value: BigInt(commitChange) });
  }

  const commitTxid = params.commitTxidOverride ?? psbtUnsignedTxid(commitPsbt);

  // --- Reveal PSBT
  const revealPsbt = new bitcoin.Psbt({ network });
  const revealSignInputs: MintSignInput[] = [];

  // Input 0: commit output (tapscript script-path, no signature)
  revealPsbt.addInput({
    hash: commitTxid,
    index: 0,
    witnessUtxo: {
      script: Buffer.from(commitPayment.output),
      value: BigInt(commitValue),
    },
    tapLeafScript: [
      {
        leafVersion: LEAF_VERSION_TAPSCRIPT,
        script: commitScript,
        controlBlock,
      },
    ],
    // Deliberately NO tapInternalKey: its presence makes wallets (Xverse)
    // default to key-path signing with the tweaked key, which the tapscript
    // CHECKSIG rejects. The leaf script already carries the owner pubkey.
  });

  // The commit input needs a script-path signature (untweaked key) unless
  // the leaf is a bare envelope (Xverse compatibility mode).
  if (requireCommitSignature) {
    revealSignInputs.push({
      address: params.ordinalsAddress,
      index: 0,
      useTweakedSigner: false,
    });
  }

  // Optional parent input
  let parentOutputIndex: number | null = null;
  let nextInputIndex = 1;
  if (params.parent) {
    const parentOutput = await getOutputScript(params.parent.txid, params.parent.vout);
    revealPsbt.addInput({
      hash: params.parent.txid,
      index: params.parent.vout,
      witnessUtxo: {
        script: Buffer.from(parentOutput.scriptpubkey, "hex"),
        value: BigInt(params.parent.value),
      },
      ...(params.ordinalsAddress.startsWith("bc1p")
        ? { tapInternalKey: toXOnly(params.ordinalsPublicKey) }
        : {}),
    });
    revealSignInputs.push({
      address: params.ordinalsAddress,
      index: nextInputIndex,
      useTweakedSigner: true,
    });
    nextInputIndex++;
  }

  // Outputs: parent preserved first (exact value), then child, then artist.
  if (params.parent) {
    revealPsbt.addOutput({ address: params.ordinalsAddress, value: BigInt(params.parent.value) });
    parentOutputIndex = 0;
  }
  const childOutputIndex = params.parent ? 1 : 0;
  revealPsbt.addOutput({ address: params.ordinalsAddress, value: BigInt(params.postageSats) });
  revealPsbt.addOutput({ address: params.artistAddress, value: BigInt(params.artistFeeSats) });

  // --- FIFO safety
  const inputs = params.parent
    ? [
        { value: params.parent.value, isOrdinal: true, inscriptionOffset: params.parent.offset },
        { value: commitValue, isOrdinal: true, inscriptionOffset: 0 },
      ]
    : [{ value: commitValue, isOrdinal: true, inscriptionOffset: 0 }];

  const outputs: TransactionOutput[] = [];
  if (params.parent) outputs.push({ value: params.parent.value, purpose: "buyer-ordinal" });
  outputs.push({ value: params.postageSats, purpose: "buyer-ordinal" });
  outputs.push({ value: params.artistFeeSats, purpose: "marketplace-fee" });

  if (params.parent) {
    const parentCheck = validateInscriptionTransfer(inputs, outputs, 0, 0);
    if (!parentCheck.valid) {
      throw new Error(`PARENT SAFETY: ${parentCheck.error}. Mint aborted.`);
    }
    const childCheck = validateInscriptionTransfer(
      inputs.map((i, idx) => (idx === 0 ? { ...i, isOrdinal: false } : i)),
      outputs,
      1,
      childOutputIndex
    );
    if (!childCheck.valid) {
      throw new Error(`CHILD SAFETY: ${childCheck.error}. Mint aborted.`);
    }
  } else {
    const childCheck = validateInscriptionTransfer(inputs, outputs, 0, childOutputIndex);
    if (!childCheck.valid) {
      throw new Error(`CHILD SAFETY: ${childCheck.error}. Mint aborted.`);
    }
  }

  return {
    commitPsbtBase64: commitPsbt.toBase64(),
    commitSignInputs,
    revealPsbtBase64: revealPsbt.toBase64(),
    revealSignInputs,
    commitAddress,
    commitValueSats: commitValue,
    commitMinerFeeSats: commitMinerFee,
    revealMinerFeeSats: revealMinerFee,
    envelopeScriptHex: envelope.toString("hex"),
    controlBlockHex: controlBlock.toString("hex"),
    parentOutputIndex,
    childOutputIndex,
  };
}

/**
 * Verify that the wallet signed the commit leaf with the expected x-only key.
 * Xverse has no useTweakedSigner flag and may sign with the tweaked output key,
 * which the tapscript CHECKSIG rejects.
 */
export function assertTapscriptSignatureKey(
  signedPsbtBase64: string,
  expectedXOnlyPubkeyHex: string
): void {
  const network = bitcoin.networks.bitcoin;
  const psbt = bitcoin.Psbt.fromBase64(signedPsbtBase64, { network });
  const sigs = psbt.data.inputs[0]?.tapScriptSig ?? [];
  if (sigs.length === 0) {
    throw new Error("No tapscript signature found on the commit input");
  }
  const expected = expectedXOnlyPubkeyHex.toLowerCase();
  const used = sigs.map((s) => Buffer.from(s.pubkey).toString("hex").toLowerCase());
  if (!used.includes(expected)) {
    throw new Error(
      `Your wallet signed with ${used[0].slice(0, 16)}... instead of your ordinals key. ` +
        "It likely used the tweaked key, which the tapscript check rejects. Use Unisat or an offline signer for the reveal."
    );
  }
}

/**
 * Finalize the reveal: build the commit tapscript witness [script, controlBlock]
 * and finalize the optional parent input. Returns the raw transaction hex.
 */
export function finalizeMintReveal(psbtBase64: string): string {
  const network = bitcoin.networks.bitcoin;
  const psbt = bitcoin.Psbt.fromBase64(psbtBase64, { network });

  // Commit input (index 0): no signature, just the script and control block.
  psbt.finalizeTaprootInput(0, undefined, (_inputIndex, input) => {
    const leaf = input.tapLeafScript && input.tapLeafScript[0];
    if (!leaf) throw new Error("Missing tapLeafScript on commit input");
    const sigs = input.tapScriptSig;
    if (!sigs || sigs.length === 0) {
      // A bare envelope needs no signature; buildTapscriptWitness adds OP_TRUE.
      const bareEnvelope =
        leaf.script.length >= 6 && leaf.script[0] === 0x00 && leaf.script[1] === 0x63;
      if (!bareEnvelope) {
        throw new Error(
          "Commit input signature missing. Your wallet may not support tapscript script-path signing; Unisat is supported."
        );
      }
      return {
        finalScriptWitness: witnessStackToScriptWitness(
          buildTapscriptWitness(Buffer.from(leaf.script), Buffer.from(leaf.controlBlock))
        ),
      };
    }
    return {
      finalScriptWitness: witnessStackToScriptWitness(
        buildTapscriptWitness(
          Buffer.from(leaf.script),
          Buffer.from(leaf.controlBlock),
          Buffer.from(sigs[0].signature)
        )
      ),
    };
  });

  // Parent input (if any): finalize with the wallet's key-path signature.
  for (let i = 1; i < psbt.inputCount; i++) {
    try {
      psbt.finalizeInput(i);
    } catch {
      // Wallet may have already finalized this input.
    }
  }

  return psbt.extractTransaction().toHex();
}
