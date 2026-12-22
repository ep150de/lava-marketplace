"use client";

import React, { useEffect, useState } from "react";
import { Button } from "@/components/crt";
import { PageHeader } from "@/components/ui";

const FORGE_PATH = "/tools/lava-entropy-forge.html";

export default function EntropyPage() {
  const [checksum, setChecksum] = useState<string | null>(null);
  const [size, setSize] = useState<number | null>(null);

  // Hash the exact file the browser will download, so the displayed checksum
  // always matches this deployment (same-origin fetch).
  useEffect(() => {
    let cancelled = false;
    fetch(FORGE_PATH, { cache: "no-store" })
      .then((res) => res.arrayBuffer())
      .then((buf) => {
        if (cancelled) return;
        setSize(buf.byteLength);
        return crypto.subtle.digest("SHA-256", buf);
      })
      .then((digest) => {
        if (cancelled || !digest) return;
        const hex = Array.from(new Uint8Array(digest))
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");
        setChecksum(hex);
      })
      .catch(() => setChecksum(null));
    return () => { cancelled = true; };
  }, []);

  const steps: { title: string; body: string }[] = [
    {
      title: "AIR-GAP THE DEVICE",
      body:
        "Turn off Wi-Fi and Bluetooth, unplug Ethernet, disable hotspots. Ideally use a dedicated machine with no wallet software on it. Confirm the tool shows no red network banner.",
    },
    {
      title: "RENDER THE LAMP LOCALLY",
      body:
        "Open the Special Edition lava lamp inscription or the 10x10 Wall of Entropy in the same offline browser. The lamp is your physical chaos source.",
    },
    {
      title: "CAPTURE PHYSICAL CHAOS",
      body:
        "In lava-entropy-forge.html, start the camera pointed at the lamp and roll real dice. Camera sensor noise, flicker and motion plus dice rolls are mixed into a SHA-512 pool.",
    },
    {
      title: "DERIVE AND TRANSCRIBE",
      body:
        "Derive the 24-word BIP-39 mnemonic and the 32-byte vault preimage. Write them by hand on paper or metal. Never photograph, never paste into a connected device.",
    },
    {
      title: "VERIFY, SPLIT, WIPE",
      body:
        "Verify the wallet address on the device, split the preimage 3-of-5 with a trusted SLIP-39 tool, store each share separately, then wipe the forge and power the machine down.",
    },
  ];

  return (
    <div className="space-y-4 font-mono text-xs">
      <PageHeader
        title="WALL OF ENTROPY : POST-QUANTUM KEY FORGE"
        subtitle="PHYSICAL ENTROPY FOR SEEDS AND VAULT PREIMAGES. OFFLINE ONLY."
      />

      {/* Why physical entropy */}
      <div className="border border-crt-border p-3 space-y-2 leading-relaxed">
        <div className="text-crt-bright">WHY NOT JUST THE INSCRIPTION?</div>
        <p className="text-crt-dim">
          On-chain inscription code is public and deterministic. Anyone can read it,
          replay it and predict its output. A lava lamp animation is beautiful chaos,
          but it is still a function of code and time. It can VISUALIZE entropy; it
          cannot CREATE it.
        </p>
        <p className="text-crt-dim">
          Real entropy comes from the physical world: camera sensor noise, light
          flicker, motion, timing jitter and dice. The forge mixes those physical
          sources with the operating system CSPRNG through SHA-512. Two ceremonies
          with the same code still produce completely different walls.
        </p>
      </div>

      {/* The wall preview */}
      <div className="border border-crt-border p-3 space-y-2">
        <div className="text-crt-bright">THE WALL (10x10 / LIVE PREVIEW)</div>
        <iframe
          src="/inscriptions/wall-of-entropy-10x10.html"
          title="Wall of Entropy 10x10"
          sandbox="allow-scripts allow-same-origin"
          className="w-full"
          style={{ height: 360, border: "1px solid #664400", background: "#0a0a00" }}
        />
        <div className="text-crt-dim text-[10px]">
          CLICK A LAMP TO RESEED IT. PRESS ` OR [MENU] INSIDE THE WALL TO CUSTOMIZE.
        </div>
      </div>

      {/* Checklist */}
      <div className="border border-crt-border p-3 space-y-2">
        <div className="text-crt-bright">THE PROTOCOL (5 STEPS)</div>
        {steps.map((s, i) => (
          <div key={s.title} className="border-t border-crt-border/30 pt-2 first:border-t-0 first:pt-0">
            <div className="text-crt">
              {i + 1}. {s.title}
            </div>
            <div className="text-crt-dim text-[10px] mt-1 leading-relaxed">{s.body}</div>
          </div>
        ))}
      </div>

      {/* Download + checksum */}
      <div className="border border-crt-border p-3 space-y-2">
        <div className="text-crt-bright">LAVA-ENTROPY-FORGE.HTML</div>
        <div className="text-crt-dim text-[10px]">
          SINGLE FILE, ZERO DEPENDENCIES, NO NETWORK CALLS. MOVE IT BY USB TO THE
          AIR-GAPPED MACHINE. VERIFY THE CHECKSUM BEFORE YOU OPEN IT.
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <a href={FORGE_PATH} download>
            <Button variant="primary" size="sm">DOWNLOAD THE FORGE</Button>
          </a>
          <a href={FORGE_PATH} target="_blank" rel="noopener noreferrer">
            <Button variant="ghost" size="sm">OPEN IN NEW TAB</Button>
          </a>
        </div>
        <div className="border border-crt-border/40 p-2 text-[10px] break-all">
          <div className="text-crt-dim">SHA-256 (THIS DEPLOYMENT)</div>
          <div className="text-crt">{checksum ?? "COMPUTING..."}</div>
          {size !== null && <div className="text-crt-dim mt-1">{size.toLocaleString()} BYTES</div>}
        </div>
      </div>

      {/* Warnings */}
      <div className="border border-crt-error p-3 text-crt-error space-y-1">
        <div>SECURITY WARNINGS</div>
        <div className="text-[10px] leading-relaxed">
          <div>- NEVER GENERATE SEED WORDS ON AN ONLINE MACHINE. THE FORGE DISABLES DERIVATION WHEN IT DETECTS A NETWORK.</div>
          <div>- NO CAMERA? USE DICE. A CAMERA IS NOT REQUIRED, PHYSICAL INPUT IS.</div>
          <div>- TRANSCRIBE BY HAND. NO PRINTERS, PHOTOS, CLIPBOARD OR CLOUD NOTES.</div>
          <div>- THE SAME 3 OF 5 SLIP-39 SHARES MUST NEVER BE STORED TOGETHER.</div>
          <div>- A GENERATED SEED IS WORTHLESS UNTIL YOU VERIFY IT RESTORES THE EXPECTED WALLET ADDRESS.</div>
        </div>
      </div>
    </div>
  );
}
