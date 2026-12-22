"use client";

import React from "react";
import config from "../../../marketplace.config";
import { useMarketplaceContext } from "@/context/MarketplaceContext";
import { Badge, PageHeader, Panel } from "@/components/ui";

export default function AboutPage() {
  const { blockHeight } = useMarketplaceContext();

  // Mystery color based on block height
  const mysteryColorIndex = blockHeight ? blockHeight % 360 : 0;

  const capabilities: { title: string; body: string; badge: string }[] = [
    {
      title: "TRUSTLESS TRADING",
      badge: "PSBT",
      body:
        "Sellers sign a SIGHASH_SINGLE|ANYONECANPAY PSBT; buyers complete it with their payment inputs. Listings live on Nostr relays, and every transfer is FIFO-validated so the inscription sat can never be burned or rerouted.",
    },
    {
      title: "TIME LOCKS",
      badge: "CLTV",
      body:
        "Lock inscriptions or sats until a future date or block height with OP_CHECKLOCKTIMEVERIFY. Every entry can export a portable recovery kit (miniscript descriptor, script, control block and instructions) that works without this website.",
    },
    {
      title: "QUANTUM VAULT",
      badge: "P2WSH",
      body:
        "Move ordinals into P2WSH vaults that expose no elliptic-curve key on-chain: SIMPLE hash locks, STANDARD hybrid locks with a timelocked emergency exit, and imported PQSB level-85 vaults. Secrets are split 3-of-5 with SLIP-39.",
    },
    {
      title: "WALL OF ENTROPY",
      badge: "10x10",
      body:
        "A 100-lamp inscription built on the original lava algorithm, plus an air-gapped forge that turns camera sensor noise and dice rolls into BIP-39 seeds and vault preimages. The wall visualizes entropy; it does not create it.",
    },
    {
      title: "DELEGATE MINT",
      badge: "OPEN",
      body:
        "Delegate editions of the Wall of Entropy, open until block 1,000,000. Optional parent-child minting returns your parent lamp to you in the same transaction. Metadata records the collection and edition.",
    },
  ];

  return (
    <div className="space-y-4 font-mono max-w-3xl mx-auto">
      <PageHeader
        title="ABOUT"
        subtitle="BITCOIN LAVA LAMPS / WALL OF ENTROPY TERMINAL"
        actions={<Badge tone="dim">{config.marketplace.network.toUpperCase()}</Badge>}
      />

      {/* Collection info */}
      <Panel title="THE COLLECTION">
        <div className="text-crt text-xs leading-relaxed">
          {config.collection.description}
        </div>
        <div className="grid grid-cols-2 gap-3 text-xs mt-3">
          <div>
            <span className="text-crt-dim">ARTIST: </span>
            <span className="text-crt-bright">{config.collection.artist}</span>
          </div>
          <div>
            <span className="text-crt-dim">TOTAL SUPPLY: </span>
            <span className="text-crt">{config.collection.totalSupply.toLocaleString()}</span>
          </div>
          <div>
            <span className="text-crt-dim">PARENTS: </span>
            <span className="text-crt">{config.collection.parentInscriptionIds.length} INSCRIPTIONS</span>
          </div>
          <div>
            <span className="text-crt-dim">TECHNIQUE: </span>
            <span className="text-crt">REVERSE PROVENANCE</span>
          </div>
        </div>
      </Panel>

      {/* Colors */}
      <Panel title="22 COLORS + 1 MYSTERY">
        <div className="flex flex-wrap gap-1">
          {config.collection.colors.map((color) => (
            <span
              key={color}
              className={`text-[10px] px-1.5 py-0.5 border ${
                color.includes("Mystery")
                  ? "border-crt-bright text-crt-bright animate-pulse"
                  : "border-crt-border/50 text-crt-dim"
              }`}
            >
              {color.toUpperCase()}
            </span>
          ))}
        </div>
        {blockHeight && (
          <div className="text-crt-dim text-xs mt-2">
            MYSTERY COLOR HUE AT BLOCK {blockHeight.toLocaleString()}: {mysteryColorIndex}deg
          </div>
        )}
      </Panel>

      {/* Capabilities */}
      <Panel title="TERMINAL CAPABILITIES">
        <div className="space-y-3">
          {capabilities.map((cap) => (
            <div key={cap.title} className="border border-crt-border/40 p-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-crt-bright text-xs">{cap.title}</span>
                <Badge tone="dim">{cap.badge}</Badge>
              </div>
              <div className="text-crt-dim text-[10px] mt-1 leading-relaxed">{cap.body}</div>
            </div>
          ))}
        </div>
      </Panel>

      {/* Security model */}
      <Panel title="SECURITY MODEL">
        <ul className="space-y-1 text-[10px] text-crt-dim leading-relaxed list-none">
          <li>- NON-CUSTODIAL: the marketplace never holds your inscriptions or keys.</li>
          <li>- SELLERS COMMIT TO ONE INPUT AND ONE OUTPUT (SINGLE|ANYONECANPAY); BUYERS PAY WITH SIGHASH_ALL.</li>
          <li>- EVERY TRANSFER IS CHECKED WITH FIFO SAT ROUTING BEFORE SIGNING.</li>
          <li>- VAULT OUTPUTS ARE P2WSH: ONLY A SCRIPT HASH IS ON-CHAIN UNTIL SPEND.</li>
          <li>- VAULT OUTPUTS PRE-FUND THEIR OWN EXIT FEE BUFFER FROM THE LIVE MEMPOOL MINIMUM.</li>
          <li>- TIMELOCKS USE BITCOIN CONSENSUS (CLTV), BOUNDED BY THE 32-BIT nLockTime LIMIT (~2106).</li>
          <li>- NOSTR IDENTITY IS DERIVED FROM A WALLET SIGNATURE; LISTINGS ARE SELF-ENCRYPTED.</li>
        </ul>
      </Panel>

      {/* How trading works */}
      <Panel title="HOW TRADING WORKS">
        <div className="space-y-2 text-xs">
          {[
            "CONNECT YOUR XVERSE OR UNISAT WALLET",
            "LIST YOUR LAVA LAMP BY SIGNING A PSBT WITH SIGHASH_SINGLE|ANYONECANPAY - A TRUSTLESS, NON-CUSTODIAL LISTING THAT ONLY TRANSFERS YOUR INSCRIPTION IF YOU RECEIVE YOUR ASKING PRICE",
            "LISTINGS ARE PUBLISHED TO NOSTR RELAYS (NIP-78) - DECENTRALIZED AND CENSORSHIP-RESISTANT",
            "BUYERS COMPLETE THE PSBT BY ADDING PAYMENT INPUTS AND SIGNING WITH SIGHASH_ALL - THE TRANSACTION IS THEN BROADCAST TO THE BITCOIN NETWORK",
            `A ${config.marketplace.feePercent}% MARKETPLACE FEE IS INCLUDED AS A SEPARATE OUTPUT IN THE TRANSACTION`,
          ].map((line, i) => (
            <div key={line} className="flex gap-2">
              <span className="text-crt-bright">{i + 1}.</span>
              <span className="text-crt">{line}</span>
            </div>
          ))}
        </div>
      </Panel>

      {/* Technical details */}
      <Panel title="TECHNICAL DETAILS">
        <div className="space-y-1 text-xs">
          {[
            ["TRADING PROTOCOL", "PSBT (BIP-174)"],
            ["SELLER SIGHASH", "SINGLE|ANYONECANPAY (0x83)"],
            ["BUYER SIGHASH", "ALL (0x01)"],
            ["LISTING STORAGE", "NOSTR (NIP-78, KIND 30078)"],
            ["INSCRIPTION SAFETY", "FIFO SAT TRACKING VALIDATION"],
            ["VAULT OUTPUTS", "P2WSH (SIMPLE / STANDARD / PQSB IMPORT)"],
            ["SECRET SHARING", "SLIP-39, 3-OF-5"],
            ["TIME LOCKS", "OP_CHECKLOCKTIMEVERIFY + DESCRIPTOR RECOVERY KIT"],
            ["MINT", "DELEGATE INSCRIPTIONS + CBOR METADATA"],
            ["INDEXER", "UNISAT OPEN API"],
            ["FEE ESTIMATION", "MEMPOOL.SPACE API"],
            ["NOSTR IDENTITY", "DERIVED FROM BTC WALLET SIG"],
          ].map(([label, value]) => (
            <div key={label} className="flex justify-between gap-2">
              <span className="text-crt-dim">{label}:</span>
              <span className="text-crt text-right">{value}</span>
            </div>
          ))}
        </div>
      </Panel>

      {/* Long-term recovery */}
      <Panel title="LONG-TERM RECOVERY">
        <div className="text-crt-dim text-[10px] leading-relaxed">
          Time locks and vaults export portable descriptors, scripts and step-by-step recovery
          instructions. Keep those kits with your wallet seed backup: they are designed to work
          with Bitcoin Core, Liana or any descriptor-aware wallet decades from now, even if this
          website no longer exists.
        </div>
      </Panel>

      {/* Nostr relays */}
      <Panel title="NOSTR RELAYS">
        <div className="space-y-1 text-xs">
          {config.nostr.relays.map((relay) => (
            <div key={relay} className="text-crt">&gt; {relay}</div>
          ))}
        </div>
      </Panel>

      {/* Grandparent inscription */}
      <Panel className="border-crt-border/30">
        <div className="text-crt-dim text-xs space-y-1">
          <div>GRANDPARENT INSCRIPTION: #152930 &quot;WORLD PEACE&quot;</div>
          <div>{config.collection.parentInscriptionIds.length} PARENT INSCRIPTIONS | {config.collection.totalSupply.toLocaleString()} GRANDCHILD (LAVA LAMP) INSCRIPTIONS</div>
          <div>MARKETPLACE: {config.marketplace.name} | NETWORK: {config.marketplace.network.toUpperCase()}</div>
        </div>
      </Panel>

      {/* Warning */}
      <div className="border border-crt-border/50 p-3 text-[10px] text-crt-dim text-center">
        THIS IS AN OPEN-SOURCE, NON-CUSTODIAL MARKETPLACE. ALL TRANSACTIONS ARE
        EXECUTED ON THE BITCOIN BLOCKCHAIN AND ARE IRREVERSIBLE. ALWAYS VERIFY
        TRANSACTION DETAILS IN YOUR WALLET BEFORE SIGNING. USE AT YOUR OWN RISK.
      </div>
    </div>
  );
}
