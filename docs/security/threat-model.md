# Threat Model

Status: draft for audit. Last updated 2026-12-22.

## Assets

| Asset | Where it lives | Loss impact |
|---|---|---|
| Inscriptions | Bitcoin UTXOs | Permanent art loss |
| Sats | Bitcoin UTXOs | Financial loss |
| Vault secrets (preimages, PQSB `lock.json`) | Offline media, SLIP-39 shares | Vault loss |
| Wallet keys | Xverse / Unisat / hardware wallet | Inscription + payment loss |
| Recovery kits / descriptors | User-controlled offline copies | Loss of long-term recovery |
| Nostr identity (derived from wallet signature) | Browser | Listing takeover (cancellable) |

## Adversaries

1. **Quantum attacker (future CRQC):** breaks ECDLP on exposed keys.
2. **Classical thief:** compromises keys, malware, phishing, clipboard.
3. **Malicious or compromised indexer/relay:** lies about inscription location, owner or listings.
4. **Supply-chain attacker:** npm dependency, wallet extension, deployment.
5. **Coercer:** forces the owner to move funds.
6. **Incompetent operator (the user):** loses shares, mistypes, signs the wrong PSBT.
7. **Marketplace operator:** us. Non-custodial by design, but the frontend is a trust boundary.

## Trust boundaries

| Boundary | What crosses it | Trusted? |
|---|---|---|
| Browser ↔ wallet extension | PSBTs, addresses, signatures | Trusted to sign; we verify what we can |
| Client ↔ Unisat indexer | Inscription location, offset, owner | **Distrusted**: cross-check mempool.space; config parent IDs are authoritative |
| Client ↔ mempool.space / Blockstream | Raw txs, UTXOs, fees | **Distrusted** for correctness, trusted for availability |
| Client ↔ ordinals.com | Recursive endpoints for genealogy | Distrusted; Cloudflare-blocked from browser; collection checks no longer use it |
| Client ↔ Nostr relays | Signed listings, encrypted timelock metadata | Relays are untrusted; events are self-authenticating |
| Client ↔ Vercel hosting | The frontend itself | Trusted to serve correct code; reproducible build desired |
| Online browser ↔ air-gapped machine | Vault secrets, openings | **Only via user-carried files; secrets never in the online browser** |

## Key risks and mitigations

| Risk | Mitigation | Residual |
|---|---|---|
| Long-exposed EC pubkey | P2WSH-only vault outputs; no Taproot vault | Spend-time signature exposure from fee inputs (removed by the fee buffer) |
| Quantum break of secp256k1 | Hash-based locks (PQSB / hashlock) | Hash assumptions (Grover) |
| Hash preimage | 256-bit commitments, physical entropy | SHA-256 assumption |
| Vault secret loss | SLIP-39 3-of-5, geographic split, verification gate | Human error |
| Malware / phishing | Air-gapped generation, no telemetry, checksum verification, offline assembler for openings | Browser and OS compromises |
| One-time lock reuse | Pre-signed atomic swaps only; destroy vault file after spend | Seller double-spend attempt |
| Indexer lies | On-chain reveal parsing for parents; FIFO validation; user verifies destination | Malicious fee/UTXO data |
| Inscription misrouting | FIFO checks in every PSBT builder | Wallet display errors |
| Timelock key loss | Portable descriptor + recovery kit + drill reminder | No second key path |
| 32-bit locktime overflow | Reject dates > 2106-02-07 | Protocol limit |
| Coercion | Not addressed beyond non-custody | Accepted |

## Assumptions

- SHA-256 preimage resistance (with Grover, ~128-bit).
- Bitcoin consensus and standardness rules as of 2026.
- The user's wallet and offline machine are not already compromised.
- PQSB remains experimental and unaudited; it is bounded by its stated forgery levels.

## Non-goals

- Hiding which inscriptions a user owns (ordinals are public).
- Custody of user funds or secrets.
- Full PQSB verification in-browser.
