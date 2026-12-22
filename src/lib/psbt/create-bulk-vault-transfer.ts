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
import { validateInscriptionTransfer, type TransactionOutput } from "./validate";

bitcoin.initEccLib(ecc);

/**
 * Bulk Vault Transfer PSBT.
 *
 * Moves several inscription-bearing UTXOs into P2WSH vault outputs in one
 * transaction. Each unique UTXO becomes one vault output that carries the
 * UTXO value plus an exit fee buffer; all inscriptions in a UTXO stay together
 * (a UTXO is never split). FIFO routing is validated per inscription.
 */

export interface BulkVaultItem {
  inscriptionId: string;
  txid: string;
  vout: number;
  utxoValue: number;
  offset: number;
}

export interface CreateBulkVaultTransferParams {
  items: BulkVaultItem[];
  vaultAddress: string;
  feeRateSatVb: number;
  /** Exit fee buffer added to every vault output */
  feeBufferPerOutput: number;

  ordinalsAddress: string;
  ordinalsPublicKey: string;
  paymentAddress: string;
  paymentPublicKey: string;
}

export interface CreateBulkVaultTransferResult {
  psbtBase64: string;
  signInputs: { address: string; index: number; useTweakedSigner: boolean }[];
  minerFeeSats: number;
  totalFeeBufferSats: number;
  totalVaultOutputSats: number;
  changeSats: number;
  utxoCount: number;
  inscriptionCount: number;
}

interface UtxoGroup {
  txid: string;
  vout: number;
  value: number;
  inscriptions: { inscriptionId: string; offset: number }[];
}

function toXOnly(publicKeyHex: string): Buffer {
  const buf = Buffer.from(publicKeyHex, "hex");
  return buf.length === 33 ? buf.subarray(1) : buf;
}

export function groupByUtxo(items: BulkVaultItem[]): UtxoGroup[] {
  const map = new Map<string, UtxoGroup>();
  for (const item of items) {
    const key = `${item.txid}:${item.vout}`;
    const existing = map.get(key);
    if (existing) {
      existing.inscriptions.push({ inscriptionId: item.inscriptionId, offset: item.offset });
    } else {
      map.set(key, {
        txid: item.txid,
        vout: item.vout,
        value: item.utxoValue,
        inscriptions: [{ inscriptionId: item.inscriptionId, offset: item.offset }],
      });
    }
  }
  return [...map.values()];
}

export async function createBulkVaultTransferPsbt(
  params: CreateBulkVaultTransferParams
): Promise<CreateBulkVaultTransferResult> {
  if (params.items.length === 0) throw new Error("No inscriptions selected");
  if (params.vaultAddress === params.ordinalsAddress) {
    throw new Error("Vault address must differ from the holding address");
  }

  const network = bitcoin.networks.bitcoin;
  const psbt = new bitcoin.Psbt({ network });
  const groups = groupByUtxo(params.items);
  const paymentInputType = getPaymentInputType(params.paymentAddress);
  const signInputs: CreateBulkVaultTransferResult["signInputs"] = [];

  // --- Inscription inputs (one per UTXO) ---
  for (const group of groups) {
    const outputInfo = await getOutputScript(group.txid, group.vout);
    psbt.addInput({
      hash: group.txid,
      index: group.vout,
      witnessUtxo: {
        script: Buffer.from(outputInfo.scriptpubkey, "hex"),
        value: BigInt(group.value),
      },
    });
    if (isTaprootAddress(params.ordinalsAddress)) {
      psbt.updateInput(psbt.inputCount - 1, {
        tapInternalKey: toXOnly(params.ordinalsPublicKey),
      });
    }
    signInputs.push({
      address: params.ordinalsAddress,
      index: psbt.inputCount - 1,
      useTweakedSigner: true,
    });
  }

  const inscriptionInputCount = groups.length;
  const totalFeeBufferSats = groups.length * params.feeBufferPerOutput;

  // --- Payment UTXOs cover fee + buffers ---
  const { cardinalUtxos } = await getClassifiedUtxos(params.paymentAddress);
  let selected = selectUtxos(cardinalUtxos, 1);
  let minerFeeSats = 0;

  for (let attempt = 0; attempt < 4; attempt++) {
    const paymentInputs = Math.max(selected.selected.length, 1);
    const vsize = estimateTransactionVsize(
      inscriptionInputCount + (paymentInputType === "taproot" ? paymentInputs : 0),
      paymentInputType === "segwit" ? paymentInputs : 0,
      groups.length + 1, // vault outputs + change
      0,
      paymentInputType === "p2sh-p2wpkh" ? paymentInputs : 0
    );
    minerFeeSats = Math.ceil(vsize * params.feeRateSatVb);
    const target = minerFeeSats + totalFeeBufferSats;
    if (selected.totalValue >= target) break;
    selected = selectUtxos(cardinalUtxos, target);
  }

  if (selected.totalValue < minerFeeSats + totalFeeBufferSats) {
    throw new Error(
      `Insufficient payment UTXOs: have ${selected.totalValue}, need ${minerFeeSats + totalFeeBufferSats}`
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
    signInputs.push({ address: params.paymentAddress, index: idx, useTweakedSigner: true });
  }

  // --- Vault outputs, one per inscription UTXO (FIFO order) ---
  let totalVaultOutputSats = 0;
  for (const group of groups) {
    const value = group.value + params.feeBufferPerOutput;
    totalVaultOutputSats += value;
    psbt.addOutput({ address: params.vaultAddress, value: BigInt(value) });
  }

  const inscriptionTotal = groups.reduce((sum, g) => sum + g.value, 0);
  const changeSats =
    inscriptionTotal + selected.totalValue - totalVaultOutputSats - minerFeeSats;

  if (changeSats < 0) throw new Error("Negative change: buffers/fee exceed inputs");
  if (changeSats >= DUST_LIMIT) {
    psbt.addOutput({ address: params.paymentAddress, value: BigInt(changeSats) });
  }

  // --- FIFO validation per inscription ---
  for (let groupIndex = 0; groupIndex < groups.length; groupIndex++) {
    const group = groups[groupIndex];
    for (const inscription of group.inscriptions) {
      const inputs = groups.map((g, idx) => ({
        value: g.value,
        isOrdinal: true,
        inscriptionOffset: idx === groupIndex ? inscription.offset : 0,
      }));
      const outputs: TransactionOutput[] = groups.map((g) => ({
        value: g.value + params.feeBufferPerOutput,
        purpose: "buyer-ordinal",
      }));
      if (changeSats >= DUST_LIMIT) {
        outputs.push({ value: changeSats, purpose: "buyer-change" as const });
      }
      const check = validateInscriptionTransfer(inputs, outputs, groupIndex, groupIndex);
      if (!check.valid) {
        throw new Error(
          `INSCRIPTION SAFETY (${inscription.inscriptionId}): ${check.error}. Bulk vault aborted.`
        );
      }
    }
  }

  return {
    psbtBase64: psbt.toBase64(),
    signInputs,
    minerFeeSats,
    totalFeeBufferSats,
    totalVaultOutputSats,
    changeSats,
    utxoCount: groups.length,
    inscriptionCount: params.items.length,
  };
}
