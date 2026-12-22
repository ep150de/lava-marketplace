# Asset Safety Policy

Status: draft. Applies to every transaction the terminal builds.

## Invariants (must hold in code)

1. **No value-bearing script without an authorization check.**
   - Commit/mint scripts: owner `CHECKSIG` before the envelope.
   - Vault SIMPLE (bare hashlock) is advanced-only and requires an explicit
     acknowledgement; it must not be the default.
   - PQSB openings bind to the transaction digest.
2. **Classify UTXOs, and abort on failure.** Never treat an unclassified UTXO
   as cardinal. Inscription UTXOs are never fee inputs.
3. **FIFO validation before signing.** Every inscription input must land in its
   intended output; parents are returned at exact value.
4. **Preserve the inscription sat.** Never split an inscription output; keep
   postage; pre-fund exit fees where the spend has no classical input.
5. **Verify before broadcast.**
   - outpoint exists and is unspent,
   - witness UTXO script/value match chain data,
   - destination is fresh and of the expected type,
   - fee rate sane,
   - final witness structure valid (tapscript leaves exactly one stack item).
6. **No secret ever leaves the offline boundary.** Openings, preimages and
   seeds are handled only by offline tools; the website receives public data.
7. **One-time spends.** After an exit, destroy the old vault file and never
   sign a second spend from the same lock.

## User-facing rules

- Mint and vault flows show what each output receives before signing.
- Listed inscriptions cannot be used as parents or vault inputs until the
  listing is cancelled.
- Long timelocks warn about key loss, wallet rot and the 2106 locktime limit,
  and export a portable recovery kit.
- Recovery records are kept until the recovery succeeds; never silently
  deleted.

## Incident response

1. If an unconfirmed spend is being double-spent, attempt a higher-fee conflict
   immediately (if the mempool accepts replacement).
2. Record txids, addresses and timestamps.
3. Notify affected users with the on-chain facts, not speculation.
4. Add a regression test for the failure mode before fixing it.

## Known past incidents

- Commit `bf84...` was swept by a third-party higher-fee double spend because
  the commit script had no signature check (fixed: signature-gated commits).
