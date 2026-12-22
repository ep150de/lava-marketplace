# Vault Trading Feasibility Memo

Status: research note. Decision as of 2026-12-14: **secondary PQSB marketplace
tabled**. This memo records what would be required to revisit it.

## Context

Ordinals in PQSB vaults are controlled by one-time hash openings, not wallet
keys. ord-dropz's Quantum market ("buy into a vault of your own, or sell from
yours") is the only public example. Its swap mechanics are not documented;
only vault creation and vault-file loading are public.

## The fundamental constraint

A PQSB spend is valid only if its openings satisfy a script that binds to that
specific transaction. The openings are **one-time**: publishing them for one
transaction can leak information for any other. Therefore a sale must be a
single atomic transaction where:

- the seller's vault input is spent to the buyer's new vault,
- the buyer's payment is sent to the seller in the same transaction,
- the openings are attached by the seller, client-side, only for that final tx.

The marketplace can never hold the vault file or the openings.

## Candidate models

| Model | Description | Feasibility |
|---|---|---|
| **A. Pre-signed atomic swap** | Buyer commits payment inputs; seller runs the solver on that exact tx and signs; one broadcast. | Feasible. Best fit for one-time openings. Requires the buyer's tx to be final before the (expensive) search. |
| **B. Buyer offer book** | Buyers publish offers; a seller accepts and completes. | Feasible later, but offers must be re-bound per sale and staleness/griefing handled. |
| **C. Marketplace custody** | Site holds the vault file while listed. | **Rejected**: breaks the security model. |
| **D. Unvault-then-list** | Seller exits the vault to a wallet, then uses the normal PSBT marketplace. | Feasible today, with two fees and a brief classical-key exposure. A pragmatic bridge. |

## Technical requirements

- GPU/CPU PQSB solver integration (minutes at level 85 on a laptop; seconds on
  a RTX 5090) and an offline signing ceremony.
- Vault-file standard (format, shares, descriptor) so tools interoperate.
- Double-spend analysis: the seller must not be able to accept payment twice.
  Pre-signed atomic settlement is the mitigation.
- Pre-spend vault verification is impossible for P2WSH; buyers must accept a
  named claim or verify post-spend.
- Parent preservation if the traded item is a child (spend + return the
  parent in the same tx).
- Fee buffer, RBF/CPFP and mempool policy handling.
- Indexer support for vaulted inscriptions and listings.

## Risks

- PQSB is unaudited; a bug could lose the traded item.
- Buyer cannot verify the vault script before paying.
- Solver cost and time fall on the seller per sale.
- Low liquidity: few vaulted items, no price discovery.
- Regulatory/legal uncertainty around marketplaces.

## Recommendation

1. Do not build a vault marketplace until PQSB has an audit or a standard
   vault format emerges.
2. Meanwhile, support **D (unvault-then-list)**: the vault page already exports
   the exit kit, and the normal marketplace handles the sale afterwards.
3. If revisited, build only model A (pre-signed atomic swap) as a primitive,
   and consider partnering with ord-dropz rather than competing with an
   entrenched indexer.
4. Go/no-go criteria: audited PQSB, an interoperable vault-file standard,
   at least 20 interested holders, and a solver UX that fits in the offline
   ceremony.
