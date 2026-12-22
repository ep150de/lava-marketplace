import { Buffer } from "buffer";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import { witnessStackToScriptWitness } from "@/lib/psbt/unlock-timelock";

bitcoin.initEccLib(ecc);

/**
 * Recovery of a stranded commit output.
 *
 * A failed mint can leave the commit P2TR output unspent. Its script path is
 * the inscription envelope (which has no signature check), so it can be swept
 * with the tapleaf script and control block alone. Both are stored in the
 * legacy pending-mint reveal PSBT, so no parent inscription ID is needed.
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

export interface RecoverCommitParams {
  commitTxid: string;
  /** Base64 reveal PSBT saved by the old mint flow */
  legacyRevealPsbtBase64: string;
  destinationAddress: string;
  feeRateSatVb: number;
  /** For offline tests; fetched from mempool.space when omitted */
  commitOutput?: CommitOutput;
}

export interface RecoverCommitResult {
  psbtBase64: string;
  commitAddress: string;
  commitValueSats: number;
  destinationValueSats: number;
  minerFeeSats: number;
  estimatedVbytes: number;
}

/**
 * Build a sweep PSBT spending the commit output through the tapscript path.
 */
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
  const witnessBytes = leaf.script.length + leaf.controlBlock.length + 8;
  const estimatedVbytes = Math.ceil(10.5 + 41 + witnessBytes / 4 + 43);
  const minerFeeSats = Math.ceil(estimatedVbytes * params.feeRateSatVb);
  const destinationValueSats = actual.valueSats - minerFeeSats;

  if (destinationValueSats < 330) {
    throw new Error("Commit value is too small to sweep after the miner fee");
  }

  const psbt = new bitcoin.Psbt({ network });
  psbt.addInput({
    hash: params.commitTxid,
    index: 0,
    witnessUtxo: {
      script: Buffer.from(actual.scriptHex, "hex"),
      value: BigInt(actual.valueSats),
    },
    tapLeafScript: [
      {
        leafVersion: leaf.leafVersion,
        script: leaf.script,
        controlBlock: leaf.controlBlock,
      },
    ],
  });
  psbt.addOutput({ address: params.destinationAddress, value: BigInt(destinationValueSats) });

  return {
    psbtBase64: psbt.toBase64(),
    commitAddress: actual.address ?? "",
    commitValueSats: actual.valueSats,
    destinationValueSats,
    minerFeeSats,
    estimatedVbytes,
  };
}

/** Finalize the sweep (no signature needed) and return the raw transaction hex. */
export function finalizeCommitRecovery(psbtBase64: string): string {
  const network = bitcoin.networks.bitcoin;
  const psbt = bitcoin.Psbt.fromBase64(psbtBase64, { network });

  psbt.finalizeTaprootInput(0, undefined, (_inputIndex, input) => {
    const leaf = input.tapLeafScript && input.tapLeafScript[0];
    if (!leaf) throw new Error("Missing tapleaf script on commit input");
    return {
      finalScriptWitness: witnessStackToScriptWitness([
        Buffer.from(leaf.script),
        Buffer.from(leaf.controlBlock),
      ]),
    };
  });

  return psbt.extractTransaction().toHex();
}
