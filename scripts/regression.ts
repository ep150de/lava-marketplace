/**
 * Regression tests for existing functionality.
 *
 * Run: npx tsx scripts/regression.ts  (also part of `npm test`)
 *
 * Covers:
 * - marketplace listing / purchase validation
 * - fee calculations
 * - timelock script rebuild + descriptor + locktime bounds
 * - chain parent/envelope parsing (fixture built locally)
 * - official SLIP-39 test vectors (all 45)
 * - inscription route invariants (storage keys, Nostr d-tag)
 */
import { Buffer } from "buffer";
import * as bitcoin from "bitcoinjs-lib";
import { readFileSync } from "fs";
import path from "path";
import {
  validateListingPsbt,
  validatePurchasePsbt,
  validateInscriptionTransfer,
} from "../src/lib/psbt/validate";
import {
  calculateMarketplaceFee,
  calculateBuyerTotal,
  estimatePurchaseFees,
  estimateTransactionVsize,
} from "../src/lib/psbt/fee-calculator";
import {
  buildTimelockDescriptor,
  createTimelockAddress,
  formatLocktime,
  isBlockHeightLocktime,
  isLocktimeExpired,
  locktimeFromDate,
  MAX_LOCKTIME_DATE,
  toXOnlyPubkey,
} from "../src/lib/psbt/timelock-script";
import { parseEnvelopes } from "../src/lib/ordinals/chain-parents";
import { buildInscriptionEnvelope, encodeInscriptionId } from "../src/lib/inscribe/envelope";
import {
  combineVaultShares,
  isValidVaultShare,
  sharesBelongTogether,
  splitVaultSecret,
} from "../src/lib/vault/slip39";
import {
  NOSTR_LABEL_NAMESPACE,
  NOSTR_LISTING_KIND,
  NOSTR_TIMELOCK_LABEL,
  LISTING_LOCALSTORAGE_KEY,
  TIMELOCK_LOCALSTORAGE_KEY,
  TIMELOCK_MAX_LOCKTIME,
  TIMELOCK_THRESHOLD,
  UNSPENDABLE_INTERNAL_KEY,
} from "../src/utils/constants";
import { getTimelockDTag } from "../src/lib/nostr/timelock-schema";

let failures = 0;
function check(name: string, cond: boolean) {
  console.log((cond ? "PASS" : "FAIL") + "  " + name);
  if (!cond) failures++;
}

async function main() {
  // ---------------- Marketplace: listing validation ----------------
  const listingOk = validateListingPsbt({
    ordinalUtxoValue: 10000,
    inscriptionOffset: 0,
    listingPriceSats: 100000,
    sellerAddress: "bc1pp8jjn7mhyqzp2qs3jahl848kw2v9lhupu7fdavs9wc3tx4tkja6qd3pfyx",
  });
  check("listing valid", listingOk.valid);

  const listingLowPrice = validateListingPsbt({
    ordinalUtxoValue: 10000,
    inscriptionOffset: 0,
    listingPriceSats: 100,
    sellerAddress: "bc1pp8jjn7mhyqzp2qs3jahl848kw2v9lhupu7fdavs9wc3tx4tkja6qd3pfyx",
  });
  check("listing below dust price rejected", !listingLowPrice.valid);

  const listingBadOffset = validateListingPsbt({
    ordinalUtxoValue: 10000,
    inscriptionOffset: 20000,
    listingPriceSats: 100000,
    sellerAddress: "bc1pp8jjn7mhyqzp2qs3jahl848kw2v9lhupu7fdavs9wc3tx4tkja6qd3pfyx",
  });
  check("listing offset beyond UTXO rejected", !listingBadOffset.valid);

  const purchaseOk = validatePurchasePsbt({
    inputs: [
      { value: 1000, isOrdinal: false, inscriptionOffset: 0 },
      { value: 10000, isOrdinal: true, inscriptionOffset: 0 },
      { value: 120000, isOrdinal: false, inscriptionOffset: 0 },
    ],
    outputs: [
      { value: 11000, purpose: "buyer-ordinal" },
      { value: 100000, purpose: "seller-payment" },
      { value: 2000, purpose: "marketplace-fee" },
      { value: 17000, purpose: "buyer-change" },
    ],
    ordinalInputIndex: 1,
    buyerOutputIndex: 0,
    expectedPriceSats: 100000,
    sellerPaymentOutputIndex: 1,
    marketplaceFeeOutputIndex: 2,
    expectedMarketplaceFeeSats: 2000,
    buyerChangeOutputIndex: 3,
  });
  check("purchase valid", purchaseOk.valid);

  const purchaseBurn = validatePurchasePsbt({
    inputs: [
      { value: 1000, isOrdinal: false, inscriptionOffset: 0 },
      { value: 10000, isOrdinal: true, inscriptionOffset: 10500 },
      { value: 120000, isOrdinal: false, inscriptionOffset: 0 },
    ],
    outputs: [
      { value: 11000, purpose: "buyer-ordinal" },
      { value: 100000, purpose: "seller-payment" },
      { value: 2000, purpose: "marketplace-fee" },
      { value: 17000, purpose: "buyer-change" },
    ],
    ordinalInputIndex: 1,
    buyerOutputIndex: 0,
    expectedPriceSats: 100000,
    sellerPaymentOutputIndex: 1,
    marketplaceFeeOutputIndex: 2,
    expectedMarketplaceFeeSats: 2000,
    buyerChangeOutputIndex: 3,
  });
  check("purchase burning inscription into fees rejected", !purchaseBurn.valid);

  const purchaseTerritory = validateInscriptionTransfer(
    [{ value: 5000, isOrdinal: true, inscriptionOffset: 4500 }],
    [{ value: 4000, purpose: "buyer-ordinal" }],
    0,
    0
  );
  check("inscription past last output rejected", !purchaseTerritory.valid);

  // ---------------- Fees ----------------
  check("marketplace fee is 2%", calculateMarketplaceFee(100000) === 2000);
  check(
    "transaction vsize estimate is positive and scales with inputs",
    estimateTransactionVsize(2, 0, 2, 0) > estimateTransactionVsize(1, 0, 2, 0)
  );
  const feeEst = estimatePurchaseFees(100000, 2, 1, "taproot");
  check(
    "buyer total = price + marketplace fee + miner fee",
    calculateBuyerTotal(100000, feeEst) === 100000 + feeEst.marketplaceFeeSats + feeEst.minerFeeSats
  );

  // ---------------- Timelocks ----------------
  const owner = Buffer.from(
    "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
    "hex"
  );
  const ownerXOnly = toXOnlyPubkey(owner);
  check("toXOnlyPubkey strips prefix", ownerXOnly.length === 32);

  const lockA = createTimelockAddress(1_800_000_000, ownerXOnly);
  const lockB = createTimelockAddress(1_800_000_000, ownerXOnly);
  check("timelock address is deterministic", lockA.address === lockB.address);
  check("timelock address is P2TR", lockA.address.startsWith("bc1p"));
  check("timelock uses NUMS internal key", lockA.internalPubkey.toString("hex") === UNSPENDABLE_INTERNAL_KEY);

  const descriptor = buildTimelockDescriptor(1_800_000_000, ownerXOnly.toString("hex"));
  check(
    "timelock descriptor contains after() and owner key",
    descriptor.includes("after(1800000000)") && descriptor.includes(ownerXOnly.toString("hex"))
  );

  check("timestamp delegates to locktime", locktimeFromDate(new Date(1_800_000_000 * 1000)) === 1_800_000_000);
  let threwLow = false;
  try { locktimeFromDate(new Date(1000 * 1000)); } catch { threwLow = true; }
  check("date below CLTV threshold rejected", threwLow);
  let threwHigh = false;
  try { locktimeFromDate(new Date((TIMELOCK_MAX_LOCKTIME + 10) * 1000)); } catch { threwHigh = true; }
  check("date above 32-bit nLockTime rejected", threwHigh);
  check("max locktime date is ~2106", MAX_LOCKTIME_DATE.getUTCFullYear() === 2106);

  check("block-height locktime detected", isBlockHeightLocktime(800_000) && !isBlockHeightLocktime(TIMELOCK_THRESHOLD));
  check("expired block locktime", isLocktimeExpired(800_000, 800_001));
  check("unexpired block locktime", !isLocktimeExpired(800_010, 800_001));
  check("formatLocktime handles block heights", formatLocktime(800_000).includes("800,000"));

  // ---------------- Chain parents / envelope parsing ----------------
  const parentId =
    "e23c5c7cecee8bb8d7e642635be005a1964c803b68a5569efc67ab9fa72c8403i0";
  const childId =
    "8146ef8ffd0a19ca026101a44e48c270b45a0730f6e9427842f3058b42948dd4i2";
  const envelope = buildInscriptionEnvelope({
    delegateInscriptionId: childId,
    parentInscriptionIds: [parentId],
    metadata: { collection: "Wall of Entropy" },
  });
  const tx = new bitcoin.Transaction();
  tx.version = 2;
  tx.addInput(Buffer.alloc(32), 0xffffffff);
  tx.setWitness(0, [Buffer.from([0x01]), envelope]);
  const envelopes = parseEnvelopes(tx);
  check("parseEnvelopes finds one envelope", envelopes.length === 1);
  const parentChunks = envelopes[0]?.fields.get(3) ?? [];
  check(
    "parseEnvelopes extracts the parent tag",
    parentChunks.length === 1 && parentChunks[0].toString("hex") === encodeInscriptionId(parentId).toString("hex")
  );

  // ---------------- SLIP-39 official vectors (all 45) ----------------
  const vectorsPath = path.join(process.cwd(), "scripts", "slip39-vectors.json");
  const vectors = JSON.parse(readFileSync(vectorsPath, "utf8")) as Array<{
    [k: number]: unknown;
  }>;
  const vec = vectors as unknown as Array<[string, string | string[], string, string]>;
  let vecPass = 0;
  let vecFail = 0;
  for (const [desc, mnemonics, secret] of vec) {
    const list = Array.isArray(mnemonics) ? mnemonics : [mnemonics];
    try {
      const got = Buffer.from(combineVaultShares(list, "TREZOR")).toString("hex");
      if (secret && got === secret) vecPass++;
      else if (!secret) { vecFail++; console.log("  vector should reject:", desc); }
      else { vecFail++; console.log("  vector wrong secret:", desc); }
    } catch {
      if (secret) { vecFail++; console.log("  vector threw on valid:", desc); }
      else vecPass++;
    }
  }
  check(`all 45 official SLIP-39 vectors pass (${vecPass}/${vec.length})`, vecFail === 0 && vecPass === 45);
  const firstShare = (vec[0][1] as string[])[0];
  const pair = vec[3][1] as string[];
  check("slip39 share validity check", isValidVaultShare(firstShare));
  check("slip39 share set check", sharesBelongTogether(pair));
  const splitBack = combineVaultShares(splitVaultSecret(new Uint8Array(32).fill(7)).slice(0, 3));
  check("slip39 3-of-5 round trip", splitBack.length === 32 && splitBack.every((b) => b === 7));

  // ---------------- Protocol invariants ----------------
  check("Nostr listing kind unchanged", NOSTR_LISTING_KIND === 30078);
  check("Nostr label namespace unchanged", NOSTR_LABEL_NAMESPACE === "lava-marketplace");
  check("Nostr timelock label unchanged", NOSTR_TIMELOCK_LABEL === "timelock");
  check("listing storage key unchanged", LISTING_LOCALSTORAGE_KEY === "lava-listings");
  check("timelock storage key unchanged", TIMELOCK_LOCALSTORAGE_KEY === "lava-timelocks");
  check(
    "timelock d-tag format unchanged",
    getTimelockDTag("abc", 2) === "lava-marketplace:timelock:abc:2"
  );
  check(
    "NUMS internal key unchanged",
    UNSPENDABLE_INTERNAL_KEY === "50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0"
  );

  console.log(failures === 0 ? "\nALL REGRESSION CHECKS PASSED" : `\n${failures} REGRESSION CHECK(S) FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error("REGRESSION RUNNER CRASHED:", err);
  process.exitCode = 1;
});
