# Security Policy

## Reporting a vulnerability

Please report security issues privately via GitHub's **Private vulnerability
reporting** (Security tab → "Report a vulnerability") on this repository, or by
contacting the repository owner directly. Do not open a public issue for a
vulnerability.

Include:

- the affected file, route or tool,
- a description of the impact (funds, secrets, denial of service),
- reproduction steps or a proof of concept,
- the version or commit you tested.

## Scope

In scope: this repository's code, especially the vault, timelock, mint,
inscription envelope, PSBT construction and offline tools.

Out of scope (report upstream): the PQSB reference implementation
(Espresso Systems), `bitcoinjs-lib`, `sats-connect`, wallet extensions,
mempool.space / Unisat / ordinals.com indexers, and Nostr relays.

## Disclosure

We aim to acknowledge a report within 72 hours and to coordinate disclosure
after a fix is available. There is no bug bounty yet.
