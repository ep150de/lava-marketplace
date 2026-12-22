import { Buffer } from "buffer";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import { DUST_LIMIT } from "@/utils/constants";
import { isTaprootAddress } from "@/utils/address";
import {
  addPaymentInput,
  getClassifiedUtxos,
  getOutputScript,
  getPaymentInputType,
  selectUtxos,
} from "./utxo";
import { estimateTransactionVsize } from "./fee-calculator";
import { validateInscriptionTransfer } from "./validate";

bitcoin.initEccLib(ecc);

/**
 * Vault Transfer PSBT
 *
 * Moves an inscription into a P2WSH vault while preserving the inscription
 * sat exactly (FIFO routing) and pre-funding the future exit fee inside the
 * vault output.
 *
 * - Input 0:   Inscription UTXO (ordinals address)
 * - Input 1+:  Payment UTXOs (lock fee + optional postage top-up)
 * - Output 0:  Vault address (postage + exit fee buffer) - carries the sat
 * - Output 1:  Payment change (if any)
 */

export interface CreateVaultTransferParams {
  inscriptionId: string;
  inscriptionUtxoTxid: string;
  inscriptionUtxoVout: number;
  inscriptionUtxoValue: number;
  /** Offset of the inscription sat inside the UTXO */
  inscriptionOffset: number;

  ordinalsAddress: string;
  ordinalsPublicKey: string;
  paymentAddress: string;
  paymentPublicKey: string;

  /** Destination P2WSH vault address */
  vaultAddress: string;
  /** Value sent to the vault output (postage + exit fee buffer) */
  vaultOutputValue: number;

  feeRateSatVb: number;
}

export interface CreateVaultTransferResult {
  psbtBase64: string;
  signInputs: { address: string; index: number; useTweakedSigner: boolean }[];
  minerFeeSats: number;
  /** Sats inside the vault output reserved for the future exit */
  feeBufferSats: number;
  vaultOutputValue: number;
  changeSats: number;
}

function toXOnly(publicKeyHex: string): Buffer {
  const buf = Buffer.from(publicKeyHex, "hex");
  return buf.length === 33 ? buf.subarray(1) : buf;
}

export async function createVaultTransferPsbt(
  params: CreateVaultTransferParams
): Promise<CreateVaultTransferResult> {
  if (params.vaultOutputValue < params.inscriptionUtxoValue) {
    throw new Error(
      "Vault output must carry at least the inscription UTXO value (the sat must never be split)"
    );
  }
  if (params.inscriptionOffset < 0 || params.inscriptionOffset >= params.inscriptionUtxoValue) {
    throw new Error("Inscription offset is outside the UTXO");
  }
  if (params.vaultAddress === params.ordinalsAddress) {
    throw new Error("Vault address must differ from the current holding address");
  }

  const network = bitcoin.networks.bitcoin;
  const psbt = new bitcoin.Psbt({ network });
  const paymentInputType = getPaymentInputType(params.paymentAddress);
  const lockFeeBufferTopUp = params.vaultOutputValue - params.inscriptionUtxoValue;
  const signInputs: CreateVaultTransferResult["signInputs"] = [];

  // --- Input 0: inscription UTXO ---
  const inscriptionOutput = await getOutputScript(
    params.inscriptionUtxoTxid,
    params.inscriptionUtxoVout
  );

  psbt.addInput({
    hash: params.inscriptionUtxoTxid,
    index: params.inscriptionUtxoVout,
    witnessUtxo: {
      script: Buffer.from(inscriptionOutput.scriptpubkey, "hex"),
      value: BigInt(params.inscriptionUtxoValue),
    },
  });

  if (isTaprootAddress(params.ordinalsAddress)) {
    psbt.updateInput(0, { tapInternalKey: toXOnly(params.ordinalsPublicKey) });
  }

  signInputs.push({
    address: params.ordinalsAddress,
    index: 0,
    useTweakedSigner: true,
  });

  // --- Payment UTXOs cover lock fee + top-up ---
  const { cardinalUtxos } = await getClassifiedUtxos(params.paymentAddress);

  let selected = selectUtxos(cardinalUtxos, 1);
  let minerFeeSats = 0;

  // Grow the selection until it covers the fee for its own input count.
  for (let attempt = 0; attempt < 4; attempt++) {
    const numPaymentInputs = Math.max(selected.selected.length, 1);
    const vsize = estimateTransactionVsize(
      1 + (paymentInputType === "taproot" ? numPaymentInputs : 0),
      paymentInputType === "segwit" ? numPaymentInputs : 0,
      2, // vault output + change
      0,
      paymentInputType === "p2sh-p2wpkh" ? numPaymentInputs : 0
    );
    minerFeeSats = Math.ceil(vsize * params.feeRateSatVb);

    const target = minerFeeSats + lockFeeBufferTopUp;
    if (selected.totalValue >= target) break;
    selected = selectUtxos(cardinalUtxos, target);
  }

  const paymentTotal = selected.totalValue;

  // Re-check the final numbers
  const finalVsize = estimateTransactionVsize(
    1 + (paymentInputType === "taproot" ? selected.selected.length : 0),
    paymentInputType === "segwit" ? selected.selected.length : 0,
    2,
    0,
    paymentInputType === "p2sh-p2wpkh" ? selected.selected.length : 0
  );
  minerFeeSats = Math.ceil(finalVsize * params.feeRateSatVb);

  const requiredPayment = minerFeeSats + lockFeeBufferTopUp;
  if (paymentTotal < requiredPayment) {
    throw new Error(
      `Insufficient payment UTXOs: have ${paymentTotal} sats, need ${requiredPayment} sats`
    );
  }

  for (const utxo of selected.selected) {
    const outputInfo = await getOutputScript(utxo.txid, utxo.vout);
    const idx = addPaymentInput(
      psbt,
      utxo.txid,
      utxo.vout,
      outputInfo.scriptpubkey,
      utxo.satoshi,
      params.paymentPublicKey,
      paymentInputType
    );
    signInputs.push({
      address: params.paymentAddress,
      index: idx,
      useTweakedSigner: true,
    });
  }

  // --- Output 0: vault (receives the inscription sat) ---
  psbt.addOutput({
    address: params.vaultAddress,
    value: BigInt(params.vaultOutputValue),
  });

  // --- Output 1: change ---
  const changeSats =
    params.inscriptionUtxoValue + paymentTotal - params.vaultOutputValue - minerFeeSats;

  if (changeSats >= DUST_LIMIT) {
    psbt.addOutput({
      address: params.paymentAddress,
      value: BigInt(changeSats),
    });
  } else if (changeSats < 0) {
    throw new Error("Negative change: fee/top-up exceeds available inputs");
  }

  // --- FIFO safety: the inscription must land in Output 0 ---
  const inputs = [
    {
      value: params.inscriptionUtxoValue,
      isOrdinal: true,
      inscriptionOffset: params.inscriptionOffset,
    },
    ...selected.selected.map((u) => ({
      value: u.satoshi,
      isOrdinal: false,
      inscriptionOffset: 0,
    })),
  ];
  const outputs: Array<{ value: number; purpose: "buyer-ordinal" | "buyer-change" }> = [
    { value: params.vaultOutputValue, purpose: "buyer-ordinal" },
  ];
  if (changeSats >= DUST_LIMIT) {
    outputs.push({ value: changeSats, purpose: "buyer-change" });
  }

  const fifo = validateInscriptionTransfer(inputs, outputs, 0, 0);
  if (!fifo.valid) {
    throw new Error(`INSCRIPTION SAFETY: ${fifo.error}. Vault transfer aborted.`);
  }

  return {
    psbtBase64: psbt.toBase64(),
    signInputs,
    minerFeeSats,
    feeBufferSats: params.vaultOutputValue - params.inscriptionUtxoValue,
    vaultOutputValue: params.vaultOutputValue,
    changeSats,
  };
}
