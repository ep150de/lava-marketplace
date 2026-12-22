# Audit Scope

Status: draft. Companion to `docs/security/threat-model.md`.

## In scope (priority order)

1. **Vault cryptography and secret handling**
   - `src/lib/vault/vault-script.ts` (P2WSH SIMPLE/STANDARD, descriptors)
   - `src/lib/vault/slip39.ts` (3-of-5, library boundary)
   - `src/lib/vault/pqsb.ts` (import verification, openings sanity check)
   - `src/lib/vault/fees.ts`
2. **PSBT construction**
   - `src/lib/psbt/create-vault-transfer.ts`
   - `src/lib/psbt/create-bulk-vault-transfer.ts`
   - `src/lib/psbt/create-timelock.ts`, `unlock-timelock.ts`, `timelock-script.ts`
   - `src/lib/psbt/validate.ts`, `utxo.ts`, `fee-calculator.ts`
3. **Inscription construction**
   - `src/lib/inscribe/envelope.ts`, `mint.ts`
4. **Offline tools**
   - `public/tools/lava-entropy-forge.html`
   - `public/tools/lava-vault-exit-kit.html`
   - `public/inscriptions/wall-of-entropy-10x10.html`
5. **Web app surfaces**
   - `src/app/vault`, `src/app/mint`, `src/app/entropy`, `src/app/time-locks`
   - Wallet adapters (`src/lib/wallet/*`)
   - `src/lib/ordinals/chain-parents.ts`

## Out of scope

- The PQSB reference implementation and its security proof (Espresso Systems).
- Third-party packages (`bitcoinjs-lib`, `sats-connect`, `shamir-mnemonic-ts`, `nostr-tools`).
- Wallet extensions, indexers, relays, Vercel.
- Economic or legal aspects.

## Required evidence before an audit

- `npm test` (vault/PSBT/envelope/SLIP-39/PQSB checks) passing.
- Official SLIP-39 vectors: 45/45 (run separately against the library).
- Regtest drills: vault lock, emergency exit, PQSB import, bulk vault, timelock unlock.
- Existing timelock unlock verified in production (2026-12-25).
- Descriptor reproduction: exported kit rebuilds the same address.

## Known limitations to disclose to auditors

- PQSB is import-only; generation and solving happen offline.
- The Exit Kit validates commitments but is not a full PQSB verifier.
- The collection check parses reveal envelopes heuristically (union of parents
  in a batch reveal).
- Mint metadata numbering was dropped; the mint is open and uncapped.
- Genealogy still depends on ordinals.com recursive endpoints.
