/**
 * Smoke test for vault primitives. Run: npx tsx scripts/vault-smoke.ts
 */
import { Buffer } from "buffer";
import * as bitcoin from "bitcoinjs-lib";
import {
  addressType,
  buildVaultScript,
  commitmentFor,
  generateVaultPreimage,
} from "../src/lib/vault/vault-script";
import { groupByUtxo } from "../src/lib/psbt/create-bulk-vault-transfer";
import {
  buildVaultExit,
  estimateVaultExit,
  finalizeVaultExit,
  parseRecoveryCard,
} from "../src/lib/psbt/create-vault-exit";
import { validateInscriptionTransfer } from "../src/lib/psbt/validate";
import {
  assertTapscriptSignatureKey,
  buildCommitRecoveryFromEnvelope,
  buildCommitRecoveryPsbt,
  buildKeyPathSweepPsbt,
  buildInscriptionEnvelope,
  deriveCommitForEnvelope,
  findParentForCommit,
  encodeCbor,
  encodeInscriptionId,
  finalizeCommitRecovery,
  finalizeKeyPathSweep,
  finalizeMintReveal,
} from "../src/lib/inscribe";
import {
  checkPqsbOpenings,
  verifyPqsbVaultImport,
} from "../src/lib/vault/pqsb";
import {
  combineVaultShares,
  isValidVaultShare,
  sharesBelongTogether,
  splitVaultSecret,
} from "../src/lib/vault/slip39";

let failures = 0;
function check(name: string, cond: boolean) {
  console.log((cond ? "PASS" : "FAIL") + "  " + name);
  if (!cond) failures++;
}

const preimage = generateVaultPreimage();
const owner = Buffer.from(
  "02e0d5f5bc4e0d3ea9b6e7a5d4c3b2a1908f7e6d5c4b3a29180f7e6d5c4b3a2918",
  "hex"
);
const locktime = 1_800_000_000;

// SIMPLE
const simple = buildVaultScript({ mode: "simple", preimage });
check("simple address is P2WSH", addressType(simple.address) === "p2wsh");
check(
  "simple output script matches address",
  simple.outputScriptHex ===
    Buffer.from(
      bitcoin.address.toOutputScript(simple.address, bitcoin.networks.bitcoin)
    ).toString("hex")
);
check(
  "simple witness script hash is SHA256(script)",
  simple.witnessScriptHash ===
    Buffer.from(bitcoin.crypto.sha256(Buffer.from(simple.witnessScriptHex, "hex"))).toString("hex")
);
check(
  "simple commitment matches preimage",
  commitmentFor(preimage).toString("hex") === simple.preimageCommitmentHex
);

// STANDARD
const standard = buildVaultScript({
  mode: "standard",
  preimage,
  ownerPubkey: owner,
  recoveryLocktime: locktime,
});
check("standard address is P2WSH", addressType(standard.address) === "p2wsh");
check(
  "standard script contains commitment",
  standard.witnessScriptHex.includes(simple.preimageCommitmentHex)
);
check(
  "standard script contains owner key",
  standard.witnessScriptHex.includes(owner.toString("hex"))
);
check("standard descriptor uses after()", standard.descriptor.includes(`after(${locktime})`));

// SLIP-39 3-of-5
const secret = new Uint8Array(32);
for (let i = 0; i < 32; i++) secret[i] = i * 7;
const shares = splitVaultSecret(secret);
check("5 shares produced", shares.length === 5);
check("shares are 33 words", shares.every((s) => s.split(" ").length === 33));
check("share validates individually", shares.every(isValidVaultShare));
check("shares belong together", sharesBelongTogether([shares[0], shares[2], shares[4]]));
const restored = combineVaultShares([shares[4], shares[0], shares[2]]);
check(
  "any 3 shares reconstruct",
  Buffer.from(restored).toString("hex") === Buffer.from(secret).toString("hex")
);
let rejected2 = false;
try {
  combineVaultShares([shares[0], shares[1]]);
} catch {
  rejected2 = true;
}
check("2 shares rejected", rejected2);

// PQSB import (import-only DEEP path)
const pqsbScript = bitcoin.script.compile([
  bitcoin.opcodes.OP_SHA256,
  Buffer.from(bitcoin.crypto.sha256(Buffer.from("ab".repeat(32), "hex"))),
  bitcoin.opcodes.OP_EQUAL,
  bitcoin.opcodes.OP_DROP,
  bitcoin.opcodes.OP_DUP,
  bitcoin.opcodes.OP_HASH256,
  bitcoin.opcodes.OP_DROP,
  bitcoin.opcodes.OP_1,
]);
const pqsbPayment = bitcoin.payments.p2wsh({ redeem: { output: pqsbScript, network: bitcoin.networks.bitcoin } });
const importOk = verifyPqsbVaultImport({ address: pqsbPayment.address!, witnessScriptHex: Buffer.from(pqsbScript).toString("hex") });
check("pqsb import: script hash matches address", importOk.valid);
const importBad = verifyPqsbVaultImport({ address: pqsbPayment.address!, witnessScriptHex: "deadbeef" });
check("pqsb import: mismatch rejected", !importBad.valid);

const pqPreimage = Buffer.from("11".repeat(32), "hex");
const openScript = bitcoin.script.compile([
  bitcoin.opcodes.OP_SHA256,
  Buffer.from(bitcoin.crypto.sha256(pqPreimage)),
  bitcoin.opcodes.OP_EQUAL,
]);
const goodOpenings = checkPqsbOpenings(Buffer.from(openScript).toString("hex"), [pqPreimage.toString("hex"), Buffer.from(openScript).toString("hex")]);
check("pqsb openings: committed preimage accepted", goodOpenings.valid && goodOpenings.matchedCommitments === 1);
const badOpenings = checkPqsbOpenings(Buffer.from(openScript).toString("hex"), ["22".repeat(32), Buffer.from(openScript).toString("hex")]);
check("pqsb openings: uncommitted preimage rejected", !badOpenings.valid);

// Inscription ID encoding (ord docs example)
check(
  "inscription id i0 encodes to reversed txid",
  encodeInscriptionId("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1fi0").toString("hex") ===
    "1f1e1d1c1b1a191817161514131211100f0e0d0c0b0a09080706050403020100"
);
check(
  "inscription id i256 keeps 00 01",
  encodeInscriptionId("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1fi256").toString("hex") ===
    "1f1e1d1c1b1a191817161514131211100f0e0d0c0b0a090807060504030201000001"
);

// CBOR metadata
const cbor = encodeCbor({ collection: "Wall of Entropy", edition: 7 }).toString("hex");
check(
  "cbor metadata encoding",
  cbor === "a26a636f6c6c656374696f6e6f57616c6c206f6620456e74726f70796765646974696f6e07"
);

// Envelope structure
const delegateId = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1fi0";
const env = buildInscriptionEnvelope({ delegateInscriptionId: delegateId, metadata: { edition: 1 } });
const envHex = env.toString("hex");
check("envelope starts with OP_FALSE OP_IF push ord", envHex.startsWith("0063036f7264"));
check("envelope ends with OP_ENDIF", envHex.endsWith("68"));
check("envelope carries delegate tag 11", envHex.includes("010b20" + "1f1e1d1c1b1a191817161514131211100f0e0d0c0b0a09080706050403020100"));
check("envelope carries metadata tag 5", envHex.includes("0105"));

// Reveal finalization: tapscript witness [script, controlBlock] with no signature
const nums = Buffer.from("50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0", "hex");
const commit = bitcoin.payments.p2tr({
  internalPubkey: nums,
  scriptTree: { output: env },
  redeem: { output: env, redeemVersion: 0xc0 },
  network: bitcoin.networks.bitcoin,
});
const controlBlock = Buffer.from(commit.witness![commit.witness!.length - 1]);
const revealPsbt = new bitcoin.Psbt({ network: bitcoin.networks.bitcoin });
revealPsbt.addInput({
  hash: "00".repeat(32),
  index: 0,
  witnessUtxo: { script: Buffer.from(commit.output!), value: BigInt(1000) },
  tapLeafScript: [{ leafVersion: 0xc0, script: env, controlBlock }],
});
revealPsbt.addOutput({ address: commit.address!, value: BigInt(500) });
// Bare-envelope (Xverse compatibility) reveal: no signature, OP_TRUE argument.
const bareEnv = buildInscriptionEnvelope({ delegateInscriptionId: delegateId });
const bareCommit = bitcoin.payments.p2tr({
  internalPubkey: nums,
  scriptTree: { output: bareEnv },
  redeem: { output: bareEnv, redeemVersion: 0xc0 },
  network: bitcoin.networks.bitcoin,
});
const bareControl = Buffer.from(bareCommit.witness![bareCommit.witness!.length - 1]);
const barePsbt = new bitcoin.Psbt({ network: bitcoin.networks.bitcoin });
barePsbt.addInput({
  hash: "00".repeat(32),
  index: 0,
  witnessUtxo: { script: Buffer.from(bareCommit.output!), value: BigInt(1000) },
  tapLeafScript: [{ leafVersion: 0xc0, script: bareEnv, controlBlock: bareControl }],
});
barePsbt.addOutput({ address: bareCommit.address!, value: BigInt(500) });
const parsedBare = bitcoin.Transaction.fromHex(finalizeMintReveal(barePsbt.toBase64()));
check(
  "bare-envelope reveal finalizes with an OP_TRUE argument",
  parsedBare.ins[0].witness.length === 3 &&
    Buffer.from(parsedBare.ins[0].witness[0]).toString("hex") === "01"
);

// Wallet-provided tapscript signature (contents not verified by finalization).
revealPsbt.data.inputs[0].tapScriptSig = [
  { pubkey: nums, leafHash: Buffer.alloc(32), signature: Buffer.alloc(64, 1) },
];
const rawReveal = finalizeMintReveal(revealPsbt.toBase64());
const parsedReveal = bitcoin.Transaction.fromHex(rawReveal);
check("reveal finalizes to a parseable tx", parsedReveal.getId().length === 64);

// Wallet-signature key guard
let guardAccepts = false, guardRejects = false;
try { assertTapscriptSignatureKey(revealPsbt.toBase64(), nums.toString("hex")); guardAccepts = true; } catch {}
try { assertTapscriptSignatureKey(revealPsbt.toBase64(), "11".repeat(32)); } catch { guardRejects = true; }
check("tapscript key guard accepts the owner key", guardAccepts);
check("tapscript key guard rejects a different key", guardRejects);
check(
  "reveal witness is [sig, script, controlBlock]",
  parsedReveal.ins[0].witness.length === 3 &&
    Buffer.from(parsedReveal.ins[0].witness[0]).length === 64
);

// Bulk vault grouping: a UTXO is never split
const bulkGroups = groupByUtxo([
  { inscriptionId: "a", txid: "t1", vout: 0, utxoValue: 1000, offset: 0 },
  { inscriptionId: "b", txid: "t1", vout: 0, utxoValue: 1000, offset: 10 },
  { inscriptionId: "c", txid: "t2", vout: 1, utxoValue: 2000, offset: 5 },
]);
check(
  "bulk grouping keeps multiple inscriptions in one UTXO together",
  bulkGroups.length === 2 && bulkGroups[0].inscriptions.length === 2
);

// FIFO routing safety
const fifoOk = validateInscriptionTransfer(
  [{ value: 1000, isOrdinal: true, inscriptionOffset: 10 }, { value: 500, isOrdinal: false, inscriptionOffset: 0 }],
  [{ value: 1000, purpose: "buyer-ordinal" }, { value: 500, purpose: "buyer-change" }],
  0, 0
);
check("fifo: inscription lands in its output", fifoOk.valid);

const fifoBurn = validateInscriptionTransfer(
  [{ value: 1000, isOrdinal: true, inscriptionOffset: 950 }],
  [{ value: 900, purpose: "buyer-ordinal" }],
  0, 0
);
check("fifo: burning the inscription into fees is rejected", !fifoBurn.valid);

const fifoParent = validateInscriptionTransfer(
  [{ value: 2000, isOrdinal: true, inscriptionOffset: 5 }, { value: 1000, isOrdinal: true, inscriptionOffset: 0 }],
  [{ value: 2000, purpose: "buyer-ordinal" }, { value: 1000, purpose: "buyer-ordinal" }],
  0, 0
);
check("fifo: parent preserved in output 0", fifoParent.valid);

// Envelope: parent tag and metadata chunking
const parentEnv = buildInscriptionEnvelope({ parentInscriptionIds: [delegateId], metadata: { blob: "x".repeat(700) } });
check("envelope encodes parent tag 3", parentEnv.includes(Buffer.from([0x01, 0x03])));
check(
  "envelope splits long metadata into multiple tag-5 chunks",
  parentEnv.toString("hex").split("0105").length - 1 >= 2
);

// CBOR nested structures
check("cbor array encoding", encodeCbor([1, "a", true]).toString("hex") === "83016161f5");
check("cbor nested map encoding", encodeCbor({ a: { b: 2 } }).toString("hex") === "a16161a1616202");

// SLIP-39 128-bit secret round trip
const s16 = new Uint8Array(16);
for (let i = 0; i < 16; i++) s16[i] = i;
const sh16 = splitVaultSecret(s16);
const back16 = combineVaultShares([sh16[0], sh16[3], sh16[4]]);
check("slip39: 128-bit secret round trip", Buffer.from(back16).toString("hex") === Buffer.from(s16).toString("hex"));

// Address classification
check("address type p2tr", addressType("bc1pp8jjn7mhyqzp2qs3jahl848kw2v9lhupu7fdavs9wc3tx4tkja6qd3pfyx") === "p2tr");
check("address type p2wpkh", addressType("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4") === "p2wpkh");

(async () => {
  // Commit recovery: sweep a stranded commit through the tapscript path.
  const recoverEnv = buildInscriptionEnvelope({
    delegateInscriptionId: delegateId,
    metadata: { collection: "Wall of Entropy" },
  });
  const recoverCommit = bitcoin.payments.p2tr({
    internalPubkey: nums,
    scriptTree: { output: recoverEnv },
    redeem: { output: recoverEnv, redeemVersion: 0xc0 },
    network: bitcoin.networks.bitcoin,
  });
  const recoverControl = Buffer.from(recoverCommit.witness![recoverCommit.witness!.length - 1]);

  const legacyPsbt = new bitcoin.Psbt({ network: bitcoin.networks.bitcoin });
  legacyPsbt.addInput({
    hash: "aa".repeat(32),
    index: 0,
    witnessUtxo: { script: Buffer.from(recoverCommit.output!), value: BigInt(10822) },
    tapLeafScript: [{ leafVersion: 0xc0, script: recoverEnv, controlBlock: recoverControl }],
  });
  legacyPsbt.addOutput({ address: recoverCommit.address!, value: BigInt(10822) });

  const commitTxid = "bb".repeat(32);
  const recovery = await buildCommitRecoveryPsbt({
    commitTxid,
    legacyRevealPsbtBase64: legacyPsbt.toBase64(),
    destinationAddress: recoverCommit.address!,
    feeRateSatVb: 2,
    commitOutput: {
      scriptHex: Buffer.from(recoverCommit.output!).toString("hex"),
      valueSats: 10822,
      address: recoverCommit.address!,
    },
  });

  const rawRecovery = finalizeCommitRecovery(recovery.psbtBase64);
  const parsedRecovery = bitcoin.Transaction.fromHex(rawRecovery);
  check(
    "commit recovery spends the actual commit outpoint",
    Buffer.from(parsedRecovery.ins[0].hash).reverse().toString("hex") === commitTxid
  );
  check(
    "commit recovery pays destination minus fee",
    Number(parsedRecovery.outs[0].value) === recovery.destinationValueSats &&
      recovery.destinationValueSats < 10822
  );
  check(
    "commit recovery witness is [OP_TRUE, script, controlBlock]",
    parsedRecovery.ins[0].witness.length === 3 &&
      Buffer.from(parsedRecovery.ins[0].witness[0]).toString("hex") === "01"
  );

  // Envelope-based recovery (legacy record gone)
  // A real curve point is required for p2tr (the generator G).
  const validOwner = "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
  const candidateParent = "cc".repeat(32) + "i0";
  const derived = deriveCommitForEnvelope({
    ordinalsPublicKey: validOwner,
    delegateInscriptionId: delegateId,
    metadata: { collection: "Wall of Entropy" },
    parentInscriptionId: candidateParent,
  });
  const match = await findParentForCommit({
    commitTxid,
    ordinalsPublicKey: validOwner,
    delegateInscriptionId: delegateId,
    metadata: { collection: "Wall of Entropy" },
    candidateParentIds: ["dd".repeat(32) + "i0", candidateParent],
    commitOutput: { scriptHex: derived.outputScriptHex, valueSats: 10822, address: derived.address },
  });
  check(
    "parent scan finds the matching parent",
    match.matched && match.parentInscriptionId === candidateParent
  );

  const envelopeRecovery = await buildCommitRecoveryFromEnvelope({
    commitTxid,
    ordinalsPublicKey: validOwner,
    delegateInscriptionId: delegateId,
    metadata: { collection: "Wall of Entropy" },
    parentInscriptionId: candidateParent,
    destinationAddress: derived.address,
    feeRateSatVb: 2,
    commitOutput: { scriptHex: derived.outputScriptHex, valueSats: 10822, address: derived.address },
  });
  check(
    "envelope recovery builds a sweep",
    envelopeRecovery.destinationValueSats > 0 && envelopeRecovery.destinationValueSats < 10822
  );

  // Key-path sweep (the route a wallet like Xverse may sign)
  const keyPathSweep = await buildKeyPathSweepPsbt({
    commitTxid,
    ordinalsPublicKey: validOwner,
    delegateInscriptionId: delegateId,
    metadata: { collection: "Wall of Entropy" },
    parentInscriptionId: candidateParent,
    destinationAddress: derived.address,
    feeRateSatVb: 2,
    commitOutput: { scriptHex: derived.outputScriptHex, valueSats: 10822, address: derived.address },
  });
  const kpPsbt = bitcoin.Psbt.fromBase64(keyPathSweep.psbtBase64);
  kpPsbt.data.inputs[0].tapKeySig = Buffer.alloc(64, 2);
  const parsedKp = bitcoin.Transaction.fromHex(finalizeKeyPathSweep(kpPsbt.toBase64()));
  check(
    "key-path sweep finalizes to a one-item witness",
    parsedKp.ins[0].witness.length === 1 && Buffer.from(parsedKp.ins[0].witness[0]).length === 64
  );

  // ---------- Guided UNVAULT ----------
  // SIMPLE: no signature; raw tx witness = [preimage, script]
  const simpleVault = buildVaultScript({ mode: "simple", preimage });
  const exitDest = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
  const simpleExit = buildVaultExit({
    mode: "simple",
    witnessScriptHex: simpleVault.witnessScriptHex,
    preimageHex: simpleVault.preimageHex,
    vaultUtxo: { txid: "12".repeat(32), vout: 1, value: 1000, offset: 0 },
    destinationAddress: exitDest,
    feeRateSatVb: 2,
  });
  const simpleExitTx = simpleExit.rawTxHex ? bitcoin.Transaction.fromHex(simpleExit.rawTxHex) : null;
  check(
    "simple exit builds a raw tx with witness [preimage, script]",
    !!simpleExitTx &&
      !simpleExit.requiresSignature &&
      simpleExitTx.ins[0].witness.length === 2 &&
      Buffer.from(simpleExitTx.ins[0].witness[0]).toString("hex") === simpleVault.preimageHex &&
      Buffer.from(simpleExitTx.ins[0].witness[1]).toString("hex") === simpleVault.witnessScriptHex
  );
  check(
    "simple exit pays destination = vault value - fee",
    !!simpleExitTx && Number(simpleExitTx.outs[0].value) === simpleExit.destinationValueSats
  );

  // STANDARD (before locktime): witness = [sig, preimage, 1, script]
  const standardVault = buildVaultScript({
    mode: "standard",
    preimage,
    ownerPubkey: owner,
    recoveryLocktime: 1_900_000_000,
  });
  const standardParams = {
    mode: "standard" as const,
    witnessScriptHex: standardVault.witnessScriptHex,
    preimageHex: standardVault.preimageHex,
    vaultUtxo: { txid: "34".repeat(32), vout: 0, value: 2000, offset: 0 },
    destinationAddress: exitDest,
    feeRateSatVb: 2,
    recoveryLocktime: 1_900_000_000,
    currentBlockHeight: 900_000,
  };
  const standardEst = estimateVaultExit(standardParams);
  check("standard exit fee estimate is sane", standardEst.destinationValueSats > 0 && standardEst.minerFeeSats > 0);
  const standardExit = buildVaultExit(standardParams);
  check("standard exit requires a signature", standardExit.requiresSignature && !!standardExit.psbtBase64);
  const stdPsbt = bitcoin.Psbt.fromBase64(standardExit.psbtBase64!);
  check("standard exit PSBT carries the witnessScript", !!stdPsbt.data.inputs[0].witnessScript);
  stdPsbt.data.inputs[0].partialSig = [
    { pubkey: Buffer.from(owner), signature: Buffer.alloc(64, 9) },
  ];
  const stdFinal = finalizeVaultExit(stdPsbt.toBase64(), {
    mode: "standard",
    preimageHex: standardVault.preimageHex,
  });
  const stdTx = bitcoin.Transaction.fromHex(stdFinal.rawTxHex);
  check(
    "standard exit witness is [sig, preimage, 1, script]",
    stdTx.ins[0].witness.length === 4 &&
      Buffer.from(stdTx.ins[0].witness[1]).toString("hex") === standardVault.preimageHex &&
      Buffer.from(stdTx.ins[0].witness[2]).toString("hex") === "01" &&
      Buffer.from(stdTx.ins[0].witness[3]).toString("hex") === standardVault.witnessScriptHex
  );

  // STANDARD emergency exit (after locktime): witness = [sig, empty, script]
  const emergencyParams = {
    ...standardParams,
    recoveryLocktime: 500_000_001,
    emergency: true,
    currentBlockHeight: 900_000,
  };
  const emergencyExit = buildVaultExit(emergencyParams);
  const emPsbt = bitcoin.Psbt.fromBase64(emergencyExit.psbtBase64!);
  emPsbt.data.inputs[0].partialSig = [
    { pubkey: Buffer.from(owner), signature: Buffer.alloc(64, 7) },
  ];
  const emFinal = finalizeVaultExit(emPsbt.toBase64(), {
    mode: "standard",
    preimageHex: standardVault.preimageHex,
    emergency: true,
  });
  const emTx = bitcoin.Transaction.fromHex(emFinal.rawTxHex);
  check(
    "emergency exit witness is [sig, empty, script]",
    emTx.ins[0].witness.length === 3 &&
      Buffer.from(emTx.ins[0].witness[1]).length === 0
  );
  check("emergency exit sets nLockTime", emTx.locktime === 500_000_001);

  let futureEmergencyRejected = false;
  try {
    buildVaultExit({ ...standardParams, emergency: true });
  } catch {
    futureEmergencyRejected = true;
  }
  check("emergency exit rejected before locktime", futureEmergencyRejected);

  // Recovery card parsing
  const card = [
    "LAVA LAMPS QUANTUM VAULT RECOVERY CARD",
    "VAULT ADDRESS:  " + standardVault.address,
    "MODE:           STANDARD",
    "PREIMAGE HEX:   " + standardVault.preimageHex,
    "SCRIPT HASH:    " + standardVault.witnessScriptHash,
    "EXIT LOCKTIME:  1900000000",
    "  1. " + shares[0],
  ].join("\n");
  const parsedCard = parseRecoveryCard(card);
  check(
    "recovery card parses address, mode, preimage, locktime",
    parsedCard.vaultAddress === standardVault.address &&
      parsedCard.mode === "standard" &&
      parsedCard.preimageHex === standardVault.preimageHex &&
      parsedCard.locktime === 1_900_000_000 &&
      parsedCard.shares.length === 1
  );

  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
})();
