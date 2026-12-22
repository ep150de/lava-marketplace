import { Buffer } from "buffer";
import * as bitcoin from "bitcoinjs-lib";

/**
 * Finalize a signed PSBT and return its raw transaction.
 * SegWit witnesses do not affect the txid, so the returned txid is final.
 */
export function finalizePsbt(psbtBase64: string): { txHex: string; txid: string } {
  const network = bitcoin.networks.bitcoin;
  const psbt = bitcoin.Psbt.fromBase64(psbtBase64, { network });

  for (let i = 0; i < psbt.inputCount; i++) {
    try {
      psbt.finalizeInput(i);
    } catch {
      // Already finalized or requires custom finalization.
    }
  }

  const tx = psbt.extractTransaction();
  return { txHex: tx.toHex(), txid: tx.getId() };
}

/** Whether a PSBT has all inputs finalized. */
export function isPsbtFinalized(psbtBase64: string): boolean {
  const network = bitcoin.networks.bitcoin;
  const psbt = bitcoin.Psbt.fromBase64(psbtBase64, { network });
  return psbt.data.inputs.every(
    (input) => Boolean(input.finalScriptWitness || input.finalScriptSig)
  );
}

/** Reverse a txid to the internal (little-endian) byte order used by inputs. */
export function txidToInputHash(txid: string): Buffer {
  return Buffer.from(txid, "hex").reverse();
}
