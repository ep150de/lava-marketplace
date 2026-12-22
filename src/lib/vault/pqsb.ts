import { Buffer } from "buffer";
import * as bitcoin from "bitcoinjs-lib";

/**
 * PQSB (Practical Quantum Safe Bitcoin) interop for DEEP vaults.
 *
 * This module deliberately does NOT generate or solve PQSB locks. That
 * requires the Espresso Systems reference implementation (Python + a GPU/CPU
 * solver), which must run offline. This module verifies an imported vault and
 * sanity-checks imported openings so the website can move the inscription
 * safely.
 *
 * Reference: https://github.com/EspressoSystems/PQSB
 */

/** Published SegWit PQSB parameter table entry for level 85. */
export const PQSB_LEVEL_85 = {
  level: 85,
  positions: 9,
  commitments: 82,
  cap: 4,
  scriptBytes: 2036,
  tLengths: [56, 59, 59, 59, 59, 59, 59, 59, 59],
  signerTriesLog2: 32.9,
} as const;

export interface PqsbVaultImport {
  address: string;
  witnessScriptHex: string;
}

export interface PqsbImportResult {
  valid: boolean;
  address: string;
  witnessScriptHash: string;
  scriptLength: number;
  layoutHint: string | null;
  warnings: string[];
}

/**
 * Verify that a witness script matches the P2WSH address it claims to live at.
 * The script itself is NOT secret (only the openings are), but it is hidden
 * on-chain until spend.
 */
export function verifyPqsbVaultImport(v: PqsbVaultImport): PqsbImportResult {
  const warnings: string[] = [
    "PQSB is unaudited research code. Only use amounts you can afford to lose.",
    "This site does not generate or solve PQSB locks; use the Espresso reference tooling offline.",
    "The script cannot be checked against the chain until the vault is spent.",
  ];

  let program: Buffer;
  try {
    const decoded = bitcoin.address.fromBech32(v.address.trim());
    if (decoded.version !== 0 || decoded.data.length !== 32) {
      throw new Error("Not a P2WSH address");
    }
    program = Buffer.from(decoded.data);
  } catch {
    return {
      valid: false,
      address: v.address,
      witnessScriptHash: "",
      scriptLength: 0,
      layoutHint: null,
      warnings: [...warnings, "Address is not a valid bc1q P2WSH address."],
    };
  }

  let script: Buffer;
  try {
    script = Buffer.from(v.witnessScriptHex.trim(), "hex");
    if (script.length === 0) throw new Error("empty");
  } catch {
    return {
      valid: false,
      address: v.address,
      witnessScriptHash: "",
      scriptLength: 0,
      layoutHint: null,
      warnings: [...warnings, "Witness script is not valid hex."],
    };
  }

  const hash = Buffer.from(bitcoin.crypto.sha256(script));
  const valid = hash.equals(program);

  let layoutHint: string | null = null;
  if (script.length === PQSB_LEVEL_85.scriptBytes) {
    layoutHint = "Length matches the SegWit PQSB level-85 layout (9 positions, 82 commitments, cap 4).";
  } else if (script.length >= 1000 && script.length <= 3600) {
    layoutHint = "Length is within the standard P2WSH PQSB range but does not match level 85.";
  }

  if (!valid) {
    warnings.push(
      "Script hash does NOT match the address witness program. Do not send funds to this pair."
    );
  }

  return {
    valid,
    address: v.address.trim(),
    witnessScriptHash: hash.toString("hex"),
    scriptLength: script.length,
    layoutHint,
    warnings,
  };
}

export interface PqsbWitnessCheck {
  valid: boolean;
  revealedItems: number;
  matchedCommitments: number;
  unmatchedItems: number;
  reasons: string[];
}

/**
 * Structural sanity check of imported PQSB openings.
 *
 * This is NOT a full PQSB verifier. It checks that:
 *  - the last witness item is the witness script,
 *  - every revealed preimage hashes to a 32-byte commitment pushed by the script,
 *  - no uncommitted items are present.
 * The full cap/positions check must be done by the offline reference solver.
 */
export function checkPqsbOpenings(
  witnessScriptHex: string,
  witnessStackHex: string[]
): PqsbWitnessCheck {
  const reasons: string[] = [];
  const script = Buffer.from(witnessScriptHex, "hex");

  if (witnessStackHex.length === 0) {
    return { valid: false, revealedItems: 0, matchedCommitments: 0, unmatchedItems: 0, reasons: ["Empty witness"] };
  }

  const last = Buffer.from(witnessStackHex[witnessStackHex.length - 1], "hex");
  if (!last.equals(script)) {
    reasons.push("Final witness item is not the imported witness script.");
  }

  // Collect 32-byte constants pushed by the script (the commitments).
  const commitments = new Set<string>();
  for (let i = 0; i < script.length; i++) {
    const op = script[i];
    if (op >= 0x01 && op <= 0x4b) {
      if (op === 32 && i + 33 <= script.length) {
        commitments.add(script.subarray(i + 1, i + 33).toString("hex"));
      }
      i += op;
    }
  }

  let revealed = 0;
  let matched = 0;
  let unmatched = 0;

  // Every item except the script should be a commitment opening.
  for (let i = 0; i < witnessStackHex.length - 1; i++) {
    const item = Buffer.from(witnessStackHex[i], "hex");
    if (item.length === 0) continue;
    revealed++;
    const h = Buffer.from(bitcoin.crypto.sha256(item)).toString("hex");
    if (commitments.has(h)) matched++;
    else unmatched++;
  }

  if (unmatched > 0) reasons.push(`${unmatched} witness item(s) do not hash to a script commitment.`);
  if (matched === 0) reasons.push("No revealed item matches a script commitment.");

  return {
    valid: reasons.length === 0 && unmatched === 0 && matched > 0,
    revealedItems: revealed,
    matchedCommitments: matched,
    unmatchedItems: unmatched,
    reasons,
  };
}

export interface PqsbSolverRequest {
  format: "lava-pqsb-solver-request";
  version: 1;
  createdAt: number;
  network: "bitcoin";
  vaultAddress: string;
  witnessScriptHex: string;
  destinationAddress: string;
  psbtBase64: string;
  instructions: string;
}

/** Build the file handed to the offline solver. */
export function buildPqsbSolverRequest(params: {
  vaultAddress: string;
  witnessScriptHex: string;
  destinationAddress: string;
  psbtBase64: string;
}): PqsbSolverRequest {
  return {
    format: "lava-pqsb-solver-request",
    version: 1,
    createdAt: Math.floor(Date.now() / 1000),
    network: "bitcoin",
    ...params,
    instructions:
      "Run the Espresso PQSB solver offline against this PSBT and witness script. " +
      "Bring the resulting openings back in the offline Exit Kit. Never paste secrets into a networked browser.",
  };
}
