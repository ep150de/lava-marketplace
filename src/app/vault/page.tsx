"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Buffer } from "buffer";
import { Button, Loader } from "@/components/crt";
import { Badge, EmptyState, PageHeader, Panel, toast } from "@/components/ui";
import { useWallet } from "@/hooks/useWallet";
import { useInscriptions } from "@/hooks/useInscriptions";
import { useListings } from "@/hooks/useListings";
import { useFeeRate } from "@/hooks/useFeeRate";
import { getInscriptionPreviewUrl, isCollectionInscription, type InscriptionData } from "@/lib/ordinals";
import {
  assessAddressExposure,
  buildVaultScript,
  fetchAddressStats,
  fetchMempoolMinimumFeeRate,
  generateVaultPreimage,
  outputScriptHexForAddress,
  p2wshAddressForScript,
  requiredVaultFeeBuffer,
  splitVaultSecret,
  verifyPqsbVaultImport,
  type AddressStats,
  type ExposureReport,
  type PqsbImportResult,
  type VaultMode,
  type VaultScriptResult,
} from "@/lib/vault";
import { createVaultTransferPsbt } from "@/lib/psbt/create-vault-transfer";
import { createBulkVaultTransferPsbt } from "@/lib/psbt/create-bulk-vault-transfer";
import VaultExitPanel from "@/components/vault/VaultExitPanel";
import { formatBtc, formatSats, truncateInscriptionId } from "@/utils/format";

type Step = "idle" | "building" | "signing" | "broadcasting" | "complete" | "error";

interface BulkResult {
  vault: VaultScriptResult;
  shares: string[];
  inscriptionIds: string[];
  txid: string;
}

const BULK_CHUNK_SIZE = 20;
const BULK_RECOVERY_SECONDS = 365 * 86_400;

export default function VaultPage() {
  const { connected, adapter, ordinalsAddress, ordinalsPublicKey, paymentAddress, paymentPublicKey } = useWallet();
  const { inscriptions, loading: inscriptionsLoading } = useInscriptions("all");
  const { getListingForInscription } = useListings("all");
  const { feeRates } = useFeeRate();

  const [selected, setSelected] = useState<InscriptionData | null>(null);
  const [isLamp, setIsLamp] = useState<boolean | null>(null);

  const [mode, setMode] = useState<VaultMode | "deep">("standard");
  const [vault, setVault] = useState<VaultScriptResult | null>(null);
  const [shares, setShares] = useState<string[] | null>(null);

  // DEEP mode is import-only: PQSB generation and solving happen offline.
  const [deepAddress, setDeepAddress] = useState("");
  const [deepScript, setDeepScript] = useState("");
  const [deepResult, setDeepResult] = useState<PqsbImportResult | null>(null);

  // Bulk vaulting
  const [bulkMode, setBulkMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkProgress, setBulkProgress] = useState<string | null>(null);
  const [bulkResults, setBulkResults] = useState<BulkResult[]>([]);
  const [vaultQuery, setVaultQuery] = useState("");
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [simpleAck, setSimpleAck] = useState(false);
  const [vaultView, setVaultView] = useState<"vault" | "exit">("vault");

  const [destinationMode, setDestinationMode] = useState<"generated" | "external">("generated");
  const [externalAddress, setExternalAddress] = useState("");
  const [externalStats, setExternalStats] = useState<AddressStats | null>(null);
  const [externalError, setExternalError] = useState<string | null>(null);

  const [exposure, setExposure] = useState<ExposureReport | null>(null);
  const [minFeeRate, setMinFeeRate] = useState(1);

  const [step, setStep] = useState<Step>("idle");
  const [error, setError] = useState<string | null>(null);
  const [txid, setTxid] = useState<string | null>(null);

  // Live mempool minimum (for the exit fee buffer)
  useEffect(() => {
    let cancelled = false;
    fetchMempoolMinimumFeeRate().then((r) => { if (!cancelled) setMinFeeRate(r); });
    return () => { cancelled = true; };
  }, []);

  // Exposure is per holding address, so scan it once
  useEffect(() => {
    if (!ordinalsAddress) { setExposure(null); return; }
    let cancelled = false;
    const vaultScripts = new Set<string>();
    if (vault) vaultScripts.add(vault.outputScriptHex);
    if (mode === "deep" && deepAddress) {
      const out = outputScriptHexForAddress(deepAddress);
      if (out) vaultScripts.add(out);
    }
    assessAddressExposure(ordinalsAddress, vaultScripts).then((r) => {
      if (!cancelled) setExposure(r);
    });
    return () => { cancelled = true; };
  }, [ordinalsAddress, vault, mode, deepAddress]);

  // Check collection membership only for the selected inscription
  useEffect(() => {
    if (!selected) { setIsLamp(null); return; }
    let cancelled = false;
    isCollectionInscription(selected).then((v) => { if (!cancelled) setIsLamp(v); });
    return () => { cancelled = true; };
  }, [selected]);

  const effectiveFeeRate = useMemo(() => {
    const base = feeRates?.economy ?? 1;
    return Math.max(base, minFeeRate);
  }, [feeRates, minFeeRate]);

  const generateVault = useCallback(() => {
    if (!ordinalsPublicKey || mode === "deep") return;
    const preimage = generateVaultPreimage();
    const recoveryLocktime = Math.floor(Date.now() / 1000) + 365 * 86_400;
    const result = buildVaultScript({
      mode,
      preimage,
      ownerPubkey: Buffer.from(ordinalsPublicKey, "hex"),
      recoveryLocktime,
    });
    setVault(result);
    setShares(null);
  }, [mode, ordinalsPublicKey]);

  const toggleSelectedId = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const revealShares = useCallback(() => {
    if (!vault) return;
    const preimage = Buffer.from(vault.preimageHex, "hex");
    setShares(splitVaultSecret(preimage));
  }, [vault]);

  const downloadRecoveryCard = useCallback((vaultOverride?: VaultScriptResult, sharesOverride?: string[]) => {
    const v = vaultOverride ?? vault;
    const sh = sharesOverride ?? shares;
    if (!v || !sh) return;
    const lines = [
      "LAVA LAMPS QUANTUM VAULT RECOVERY CARD",
      "=====================================",
      "",
      "This card plus your wallet seed controls the vault.",
      "Keep it offline. Any 3 of the 5 shares below restore the vault secret.",
      "",
      "VAULT ADDRESS:  " + v.address,
      "MODE:           " + v.mode.toUpperCase(),
      "DESCRIPTOR:     " + v.descriptor,
      "SCRIPT HASH:    " + v.witnessScriptHash,
      "PREIMAGE COMMIT:" + v.preimageCommitmentHex,
      "PREIMAGE HEX:   " + v.preimageHex,
      v.recoveryLocktime ? "EXIT LOCKTIME:  " + v.recoveryLocktime : "",
      "",
      "SLIP-39 SHARES (3 of 5 required):",
      ...sh.map((word, i) => `  ${i + 1}. ${word}`),
      "",
      "Recover with any SLIP-39 tool: combine 3 shares to get the preimage.",
    ].filter(Boolean);

    const blob = new Blob([lines.join("\n")], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `lava-vault-recovery-${v.address.slice(4, 12)}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [vault, shares]);

  const checkExternal = useCallback(async () => {
    setExternalError(null);
    setExternalStats(null);
    if (!externalAddress.trim()) return;
    try {
      const stats = await fetchAddressStats(externalAddress.trim());
      setExternalStats(stats);
      if (stats.txCount > 0) {
        setExternalError("This address has transaction history. Use a fresh, never-used address.");
      }
    } catch {
      setExternalError("Could not check the address. Try again.");
    }
  }, [externalAddress]);

  const verifyDeep = useCallback(() => {
    setDeepResult(
      verifyPqsbVaultImport({ address: deepAddress, witnessScriptHex: deepScript })
    );
  }, [deepAddress, deepScript]);

  const filteredVaultInscriptions = useMemo(() => {
    const query = vaultQuery.trim().toLowerCase();
    if (!query) return inscriptions;
    return inscriptions.filter(
      (i) =>
        i.inscriptionId.toLowerCase().includes(query) ||
        String(i.inscriptionNumber).includes(query)
    );
  }, [inscriptions, vaultQuery]);

  const previewTarget = useMemo(
    () => inscriptions.find((i) => i.inscriptionId === previewId) ?? selected,
    [inscriptions, previewId, selected]
  );

  const selectedTotalSats = useMemo(
    () =>
      inscriptions
        .filter((i) => selectedIds.has(i.inscriptionId))
        .reduce((sum, i) => sum + i.outputValue, 0),
    [inscriptions, selectedIds]
  );

  const selectAllVisible = useCallback(() => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const insc of filteredVaultInscriptions) next.add(insc.inscriptionId);
      return next;
    });
  }, [filteredVaultInscriptions]);

  const vaultAddress =
    mode === "deep"
      ? deepResult?.valid
        ? deepResult.address
        : null
      : destinationMode === "generated"
        ? vault?.address ?? null
        : externalAddress.trim() || null;

  const feeBufferSats = requiredVaultFeeBuffer(
    mode === "deep" ? "pqsb" : mode,
    effectiveFeeRate
  );
  const vaultOutputValue = selected ? selected.outputValue + feeBufferSats : 0;

  const handleVault = useCallback(async () => {
    if (!adapter || !selected || !vaultAddress || !ordinalsAddress || !ordinalsPublicKey || !paymentAddress || !paymentPublicKey) return;

    setError(null);
    setTxid(null);
    setStep("building");

    try {
      const { output } = selected;
      const [txidPart, voutPart] = output.split(":");
      if (!txidPart || voutPart === undefined) throw new Error("Could not parse inscription outpoint");

      const result = await createVaultTransferPsbt({
        inscriptionId: selected.inscriptionId,
        inscriptionUtxoTxid: txidPart,
        inscriptionUtxoVout: parseInt(voutPart, 10),
        inscriptionUtxoValue: selected.outputValue,
        inscriptionOffset: selected.offset,
        ordinalsAddress,
        ordinalsPublicKey,
        paymentAddress,
        paymentPublicKey,
        vaultAddress,
        vaultOutputValue,
        feeRateSatVb: effectiveFeeRate,
      });

      setStep("signing");
      const signed = await adapter.signPsbt({
        psbt: result.psbtBase64,
        signInputs: result.signInputs,
        broadcast: false,
        autoFinalize: true,
      });

      setStep("broadcasting");
      const broadcastTxid = await adapter.broadcast(signed.signedPsbt);
      setTxid(broadcastTxid);
      setStep("complete");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Vault transfer failed");
      setStep("error");
    }
  }, [
    adapter, selected, vaultAddress, ordinalsAddress, ordinalsPublicKey,
    paymentAddress, paymentPublicKey, vaultOutputValue, effectiveFeeRate,
  ]);

  const handleBulkVault = useCallback(async () => {
    if (!adapter || !ordinalsAddress || !ordinalsPublicKey || !paymentAddress || !paymentPublicKey) return;

    const items = inscriptions.filter((i) => selectedIds.has(i.inscriptionId));
    if (items.length === 0) return;

    setBulkResults([]);
    setBulkProgress("STARTING...");

    const chunks: InscriptionData[][] = [];
    for (let i = 0; i < items.length; i += BULK_CHUNK_SIZE) {
      chunks.push(items.slice(i, i + BULK_CHUNK_SIZE));
    }

    const results: BulkResult[] = [];
    try {
      for (let c = 0; c < chunks.length; c++) {
        const chunk = chunks[c];
        setBulkProgress(`CHUNK ${c + 1}/${chunks.length}: GENERATING VAULT...`);

        const preimage = generateVaultPreimage();
        const vaultData = buildVaultScript({
          mode: "standard",
          preimage,
          ownerPubkey: Buffer.from(ordinalsPublicKey, "hex"),
          recoveryLocktime: Math.floor(Date.now() / 1000) + BULK_RECOVERY_SECONDS,
        });
        const shareList = splitVaultSecret(preimage);

        setBulkProgress(`CHUNK ${c + 1}/${chunks.length}: BUILDING PSBT...`);
        const vaultItems = chunk.map((insc) => {
          const [txid, vout] = insc.output.split(":");
          return {
            inscriptionId: insc.inscriptionId,
            txid,
            vout: parseInt(vout, 10),
            utxoValue: insc.outputValue,
            offset: insc.offset,
          };
        });

        const built = await createBulkVaultTransferPsbt({
          items: vaultItems,
          vaultAddress: vaultData.address,
          feeRateSatVb: effectiveFeeRate,
          feeBufferPerOutput: requiredVaultFeeBuffer("standard", effectiveFeeRate),
          ordinalsAddress,
          ordinalsPublicKey,
          paymentAddress,
          paymentPublicKey,
        });

        setBulkProgress(`CHUNK ${c + 1}/${chunks.length}: SIGN IN WALLET...`);
        const signed = await adapter.signPsbt({
          psbt: built.psbtBase64,
          signInputs: built.signInputs,
          broadcast: false,
          autoFinalize: true,
        });

        setBulkProgress(`CHUNK ${c + 1}/${chunks.length}: BROADCASTING...`);
        const txid = await adapter.broadcast(signed.signedPsbt);

        results.push({
          vault: vaultData,
          shares: shareList,
          inscriptionIds: chunk.map((i) => i.inscriptionId),
          txid,
        });
        setBulkResults([...results]);
        setBulkProgress(`CHUNK ${c + 1}/${chunks.length}: DONE ${txid.slice(0, 12)}...`);
      }
      setBulkProgress(`ALL ${chunks.length} CHUNKS VAULTED`);
      setSelectedIds(new Set());
      toast(`${items.length} inscriptions vaulted`, "success");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Bulk vault failed";
      setBulkProgress(`ERROR: ${message}`);
      toast(message, "error");
    }
  }, [
    adapter, ordinalsAddress, ordinalsPublicKey, paymentAddress, paymentPublicKey,
    inscriptions, selectedIds, effectiveFeeRate,
  ]);

  if (!connected) {
    return (
      <div className="space-y-4 font-mono text-center py-12">
        <pre className="text-crt-dim text-xs leading-tight inline-block text-left">
{`
  ┌─────────────────────────────────────┐
  │                                     │
  │   WALLET NOT CONNECTED              │
  │                                     │
  │   CONNECT YOUR WALLET TO SCAN      │
  │   YOUR ORDINALS AND MOVE THEM      │
  │   INTO A QUANTUM-HARDENED VAULT.    │
  │                                     │
  └─────────────────────────────────────┘
`}
        </pre>
      </div>
    );
  }

  const busy = step === "building" || step === "signing" || step === "broadcasting";

  return (
    <div className="space-y-4 font-mono text-xs">
      <PageHeader
        title="QUANTUM VAULT"
        subtitle="MOVE ORDINALS INTO A P2WSH VAULT OR EXIT ONE THAT EXPOSES NO PUBLIC KEY ON-CHAIN"
      />

      <div className="flex items-center gap-2 font-mono text-xs" role="tablist" aria-label="Vault action">
        <button
          role="tab"
          aria-selected={vaultView === "vault"}
          onClick={() => setVaultView("vault")}
          className={`px-3 py-1 border cursor-pointer ${vaultView === "vault" ? "bg-crt text-crt-bg border-crt" : "border-crt-border text-crt-dim hover:text-crt hover:border-crt-dim"}`}
        >
          VAULT IN
        </button>
        <button
          role="tab"
          aria-selected={vaultView === "exit"}
          onClick={() => setVaultView("exit")}
          className={`px-3 py-1 border cursor-pointer ${vaultView === "exit" ? "bg-crt text-crt-bg border-crt" : "border-crt-border text-crt-dim hover:text-crt hover:border-crt-dim"}`}
        >
          UNVAULT
        </button>
      </div>

      {vaultView === "exit" ? (
        <VaultExitPanel />
      ) : (
        <>

      {/* Holding address exposure */}
      {exposure && (
        <Panel
          title={`HOLDING ADDRESS EXPOSURE: ${exposure.label}`}
          right={<Badge tone={exposure.level === "VAULTED" ? "ok" : exposure.level === "EXPOSED" ? "danger" : "warn"}>{exposure.addressType.toUpperCase()}</Badge>}
          tone={exposure.level === "VAULTED" ? "success" : exposure.level === "EXPOSED" ? "danger" : "warning"}
        >
          <div className="text-crt-dim">{exposure.reason}</div>
        </Panel>
      )}

      <Panel tone="warning" className="text-[10px] text-crt-dim">
        VAULTED INSCRIPTIONS CANNOT BE SOLD THROUGH NORMAL MARKETPLACES UNTIL UNVAULTED.
        ONLY VAULT WHAT YOU PLAN TO HOLD.
      </Panel>

      <div className="text-crt-dim text-[10px]">
        OFFLINE TOOLS:{" "}
        <a href="/tools/lava-vault-exit-kit.html" target="_blank" rel="noopener noreferrer" className="text-crt underline">
          VAULT EXIT KIT
        </a>{" "}
        (ASSEMBLE AN EXIT TX AIR-GAPPED) /{" "}
        <a href="/tools/lava-entropy-forge.html" target="_blank" rel="noopener noreferrer" className="text-crt underline">
          ENTROPY FORGE
        </a>{" "}
        (SEED + PREIMAGE CEREMONY)
      </div>

      {/* Inscription selection */}
      <Panel title="1. SELECT INSCRIPTIONS">
        <div className="flex items-center gap-2 mb-2 flex-wrap">
          <button
            onClick={() => setBulkMode(false)}
            className={`px-2 py-0.5 cursor-pointer ${!bulkMode ? "bg-crt text-crt-bg" : "text-crt-dim hover:text-crt"}`}
          >
            SINGLE
          </button>
          <button
            onClick={() => setBulkMode(true)}
            className={`px-2 py-0.5 cursor-pointer ${bulkMode ? "bg-crt text-crt-bg" : "text-crt-dim hover:text-crt"}`}
          >
            BULK
          </button>
          <input
            value={vaultQuery}
            onChange={(e) => setVaultQuery(e.target.value)}
            placeholder="SEARCH # OR ID"
            aria-label="Search inscriptions"
            className="flex-1 min-w-40 bg-transparent border border-crt-dim text-crt font-mono text-xs px-2 py-1 outline-none placeholder:text-crt-border"
          />
        </div>

        {inscriptionsLoading ? (
          <Loader text="SCANNING WALLET" variant="cursor" />
        ) : inscriptions.length === 0 ? (
          <EmptyState title="NO INSCRIPTIONS FOUND" hint="Connect a wallet that holds ordinals." />
        ) : (
          <>
            <div className="max-h-64 overflow-y-auto ui-scroll space-y-1 pr-1">
              {filteredVaultInscriptions.map((insc) => {
                const active = bulkMode
                  ? selectedIds.has(insc.inscriptionId)
                  : selected?.inscriptionId === insc.inscriptionId;
                const listed = Boolean(getListingForInscription(insc.inscriptionId));
                return (
                  <button
                    key={insc.inscriptionId}
                    onClick={() => {
                      if (listed) return;
                      setPreviewId(insc.inscriptionId);
                      if (bulkMode) {
                        toggleSelectedId(insc.inscriptionId);
                      } else {
                        setSelected(insc);
                        setStep("idle");
                        setTxid(null);
                      }
                    }}
                    disabled={listed}
                    aria-pressed={active}
                    className={`w-full flex items-center gap-2 text-left px-2 py-1 border transition-all ${
                      listed
                        ? "border-crt-border/20 text-crt-border cursor-not-allowed"
                        : active
                          ? "border-crt text-crt bg-crt/10"
                          : "border-crt-border/30 text-crt-dim hover:border-crt-dim hover:text-crt cursor-pointer"
                    }`}
                  >
                    <span aria-hidden="true" className="text-crt-bright">
                      {active ? "[x]" : "[ ]"}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="text-crt-bright">#{insc.inscriptionNumber}</span>
                      <span className="ml-2">{truncateInscriptionId(insc.inscriptionId)}</span>
                      <span className="ml-2">{formatSats(insc.outputValue)} SATS</span>
                    </span>
                    {listed && <Badge tone="danger">LISTED</Badge>}
                  </button>
                );
              })}
            </div>
            {bulkMode && (
              <div className="flex items-center justify-between gap-2 mt-1 text-[10px] text-crt-dim flex-wrap">
                <div className="flex gap-2">
                  <button onClick={selectAllVisible} className="hover:text-crt cursor-pointer">[SELECT ALL VISIBLE]</button>
                  <button onClick={() => setSelectedIds(new Set())} className="hover:text-crt cursor-pointer">[CLEAR]</button>
                </div>
                <span>{selectedIds.size} SELECTED / {formatSats(selectedTotalSats)} SATS</span>
              </div>
            )}
          </>
        )}

        {previewTarget && (
          <div className="border-t border-crt-border/30 pt-2 mt-2 flex gap-2">
            <div className="w-20 h-32 shrink-0 border border-crt-border overflow-hidden bg-crt-bg">
              <iframe
                src={getInscriptionPreviewUrl(previewTarget.inscriptionId)}
                title={`Preview ${previewTarget.inscriptionId}`}
                loading="lazy"
                sandbox="allow-scripts allow-same-origin"
                className="w-full h-full pointer-events-none"
              />
            </div>
            <div className="min-w-0 text-crt-dim space-y-1">
              <div className="text-crt-bright">#{previewTarget.inscriptionNumber}</div>
              <div className="break-all text-[10px]">{previewTarget.inscriptionId}</div>
              <div className="text-[10px]">OFFSET {previewTarget.offset} / POSTAGE {formatSats(previewTarget.outputValue)} SATS</div>
              {previewTarget.inscriptionId === selected?.inscriptionId && isLamp === true && <Badge tone="ok">LAVA LAMP</Badge>}
            </div>
          </div>
        )}
      </Panel>

      {/* Vault configuration */}
      <div className="border border-crt-border p-3 space-y-2">
        <div className="text-crt-dim">2. VAULT DESTINATION</div>
        <div className="flex gap-2">
          <button
            onClick={() => setDestinationMode("generated")}
            className={`px-2 py-0.5 cursor-pointer ${destinationMode === "generated" ? "bg-crt text-crt-bg" : "text-crt-dim hover:text-crt"}`}
          >
            GENERATED VAULT
          </button>
          <button
            onClick={() => setDestinationMode("external")}
            className={`px-2 py-0.5 cursor-pointer ${destinationMode === "external" ? "bg-crt text-crt-bg" : "text-crt-dim hover:text-crt"}`}
          >
            EXTERNAL COLD ADDRESS
          </button>
        </div>

        {destinationMode === "generated" ? (
          <div className="space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-crt-dim">MODE:</span>
              {(["simple", "standard", "deep"] as (VaultMode | "deep")[]).map((m) => (
                <button
                  key={m}
                  onClick={() => { setMode(m); setVault(null); setShares(null); }}
                  className={`px-2 py-0.5 cursor-pointer ${mode === m ? "bg-crt text-crt-bg" : "text-crt-dim hover:text-crt"}`}
                >
                  {m.toUpperCase()}
                </button>
              ))}
            </div>
            <div className="text-crt-dim text-[10px]">
              {mode === "simple"
                ? "PURE HASHLOCK: NO SIGNATURE. CHEAPEST EXIT, BUT FRONT-RUNNABLE AT SPEND TIME."
                : mode === "standard"
                  ? "HYBRID: PREIMAGE + OWNER KEY, WITH A TIMELOCKED EMERGENCY EXIT."
                  : "DEEP: PQSB LEVEL 85. GENERATED AND SOLVED OFFLINE WITH THE ESPRESSO REFERENCE TOOLING; IMPORT THE VAULT HERE."}
            </div>

            {mode === "simple" && (
              <div className="border border-crt-error p-2 text-[10px] text-crt-error space-y-2">
                <div>
                  BEARER SECRET RISK: ONCE YOU BROADCAST THE EXIT, THE PREIMAGE IS PUBLIC AND ANYONE
                  CAN SPEND THE OUTPUT WITH A HIGHER FEE. USE ONLY FOR SMALL AMOUNTS OR WITH A
                  PRIVATE RELAY.
                </div>
                <label className="flex items-center gap-2 cursor-pointer text-crt">
                  <input type="checkbox" checked={simpleAck} onChange={(e) => setSimpleAck(e.target.checked)} />
                  I UNDERSTAND THE BEARER-SECRET RISK
                </label>
              </div>
            )}

            {mode === "deep" ? (
              <div className="space-y-2 border border-crt-border/40 p-2">
                <div className="text-crt-dim">IMPORT PQSB VAULT (FROM THE OFFLINE BUILDER)</div>

                <details className="border border-crt-border/30 p-2 text-[10px] text-crt-dim">
                  <summary className="cursor-pointer text-crt hover:text-crt-bright">
                    HOW TO GET THE OFFLINE BUILDER AND WHAT TO IMPORT
                  </summary>
                  <div className="mt-2 space-y-2 leading-relaxed">
                    <div className="text-crt">1. GET THE BUILDER (Espresso Systems reference implementation)</div>
                    <pre className="text-crt-dim whitespace-pre-wrap">{`git clone https://github.com/EspressoSystems/PQSB.git
cd PQSB/pqai-btc-everything/implementation-app
solver/build.sh
(cd verifier && cargo build --release)
python3 tools/pqsb_app.py    # browser builder on 127.0.0.1
# or: python3 tools/pqsb_cli.py`}</pre>
                    <div>Requires Python 3.12+, a C compiler and Rust (Windows: use WSL2). Run the regtest demo first.</div>

                    <div className="text-crt">2. CREATE A LEVEL-85 VAULT</div>
                    <pre className="text-crt-dim whitespace-pre-wrap">{`python3 -m qsb2 p2wsh new lock.json --level 85
# prints the bc1q... address to fund`}</pre>

                    <div className="text-crt">3. WHAT TO PASTE HERE</div>
                    <div>
                      ADDRESS: the bc1q... address printed by the builder.
                      <br />
                      WITNESS SCRIPT: the <span className="text-crt">script</span> field inside
                      <span className="text-crt"> lock.json</span> (hex).
                    </div>
                    <div className="text-crt-error">
                      NEVER paste lock.json itself. It contains the vault secrets (scalars, key).
                      Copy ONLY the script field. Anyone with the secrets can take the inscription.
                    </div>
                    <div>
                      Keep lock.json offline with your backups. This site only needs the public
                      address and script; it cannot spend the vault.
                    </div>
                  </div>
                </details>

                <input
                  value={deepAddress}
                  onChange={(e) => { setDeepAddress(e.target.value); setDeepResult(null); }}
                  placeholder="bc1q... PQSB vault address"
                  className="w-full bg-transparent border border-crt-dim text-crt font-mono text-xs px-2 py-1.5 outline-none placeholder:text-crt-border"
                />
                <textarea
                  value={deepScript}
                  onChange={(e) => { setDeepScript(e.target.value); setDeepResult(null); }}
                  placeholder="witness script hex (the vault script, not the openings)"
                  rows={3}
                  className="w-full bg-transparent border border-crt-dim text-crt font-mono text-[10px] px-2 py-1.5 outline-none placeholder:text-crt-border break-all"
                />
                <Button variant="ghost" size="sm" onClick={verifyDeep} disabled={!deepAddress || !deepScript}>
                  VERIFY VAULT
                </Button>
                {deepAddress && deepScript && (
                  <div className="text-crt-dim text-[10px] break-all">
                    DERIVED ADDRESS FROM SCRIPT: {p2wshAddressForScript(deepScript) ?? "INVALID SCRIPT"}
                  </div>
                )}
                {deepResult && (
                  <div className={deepResult.valid ? "text-crt-ok space-y-1" : "text-crt-error space-y-1"}>
                    <div>{deepResult.valid ? "SCRIPT HASH MATCHES ADDRESS" : "VERIFICATION FAILED"}</div>
                    <div className="text-crt-dim">SCRIPT {deepResult.scriptLength} BYTES</div>
                    {deepResult.layoutHint && <div className="text-crt-dim">{deepResult.layoutHint}</div>}
                    {deepResult.warnings.map((w, i) => (
                      <div key={i} className="text-crt-dim">! {w}</div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <>
                <Button variant="ghost" size="sm" onClick={generateVault} disabled={!ordinalsPublicKey}>
                  {vault ? "REGENERATE VAULT" : "GENERATE VAULT"}
                </Button>

            {vault && (
              <div className="border border-crt-border/40 p-2 space-y-1 break-all">
                <div><span className="text-crt-dim">ADDRESS: </span><span className="text-crt-bright">{vault.address}</span></div>
                <div><span className="text-crt-dim">MODE: </span>{vault.mode.toUpperCase()}</div>
                <div><span className="text-crt-dim">SCRIPT HASH: </span>{vault.witnessScriptHash}</div>
                <div><span className="text-crt-dim">COMMITMENT: </span>{vault.preimageCommitmentHex}</div>
                <div><span className="text-crt-dim">DESCRIPTOR: </span>{vault.descriptor}</div>
                {vault.recoveryLocktime && (
                  <div><span className="text-crt-dim">EMERGENCY EXIT: </span>{new Date(vault.recoveryLocktime * 1000).toLocaleString()}</div>
                )}
                <div className="pt-1">
                  <Button variant="secondary" size="sm" onClick={revealShares}>
                    {shares ? "HIDE SLIP-39 SHARES" : "REVEAL 3-OF-5 SLIP-39 SHARES"}
                  </Button>
                  {shares && (
                    <Button variant="ghost" size="sm" onClick={() => downloadRecoveryCard()} className="ml-2">
                      DOWNLOAD RECOVERY CARD
                    </Button>
                  )}
                </div>
                {shares && (
                  <div className="border-t border-crt-border/30 pt-2 space-y-1">
                    <div className="text-crt-error text-[10px]">
                      SECRET MATERIAL. WRITE EACH SHARE DOWN SEPARATELY. ANY 3 RESTORE THE VAULT.
                    </div>
                    {shares.map((share, i) => (
                      <div key={i} className="text-crt leading-relaxed">
                        <span className="text-crt-bright">{i + 1}.</span> {share}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
              </>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex gap-2">
              <input
                value={externalAddress}
                onChange={(e) => { setExternalAddress(e.target.value); setExternalStats(null); setExternalError(null); }}
                placeholder="bc1q... (fresh, never used)"
                className="flex-1 bg-transparent border border-crt-dim text-crt font-mono text-xs px-2 py-1.5 outline-none placeholder:text-crt-border"
              />
              <Button variant="ghost" size="sm" onClick={checkExternal} disabled={!externalAddress.trim()}>
                CHECK
              </Button>
            </div>
            {externalError && <div className="text-crt-error">{externalError}</div>}
            {externalStats && !externalError && (
              <div className="text-crt-ok">
                FRESH ADDRESS: 0 transactions. You must still control its private key.
              </div>
            )}
          </div>
        )}
      </div>

      {bulkMode && (
        <Panel title="3. BULK VAULT (STANDARD MODE / CHUNKS OF 20)">
          <div className="text-crt-dim text-[10px] mb-2 leading-relaxed">
            EACH CHUNK GETS ITS OWN VAULT SCRIPT AND ONE 3-OF-5 SLIP-39 BACKUP SET.
            EVERY VAULT OUTPUT PRE-FUNDS ITS OWN EXIT FEE BUFFER. WALLET PROMPTS APPEAR ONCE PER CHUNK.
          </div>
          <Button
            variant="primary"
            onClick={handleBulkVault}
            disabled={selectedIds.size === 0 || Boolean(bulkProgress && !bulkProgress.startsWith("ALL") && !bulkProgress.startsWith("ERROR"))}
          >
            VAULT {selectedIds.size} INSCRIPTIONS
          </Button>
          {bulkProgress && <div className="mt-2 text-crt">{bulkProgress}</div>}
          {bulkResults.length > 0 && (
            <div className="mt-3 space-y-2">
              <div className="text-crt-dim">BACKUP CARDS FOR COMPLETED CHUNKS</div>
              {bulkResults.map((r, i) => (
                <div key={i} className="border border-crt-border/40 p-2 space-y-1">
                  <div className="text-crt-bright">CHUNK {i + 1}: {r.inscriptionIds.length} INSCRIPTIONS</div>
                  <div className="text-crt-dim break-all">VAULT: {r.vault.address}</div>
                  <div className="text-crt-dim">TX: {r.txid.slice(0, 16)}...</div>
                  <Button variant="ghost" size="sm" onClick={() => downloadRecoveryCard(r.vault, r.shares)}>
                    DOWNLOAD RECOVERY CARD
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Panel>
      )}

      {/* Review */}
      {!bulkMode && selected && vaultAddress && (
        <div className="border border-crt-border p-3 space-y-1">
          <div className="text-crt-dim">3. REVIEW</div>
          <div className="border-t border-crt-border/30 my-1" />
          <div className="flex justify-between"><span className="text-crt-dim">INSCRIPTION:</span><span>{truncateInscriptionId(selected.inscriptionId)}</span></div>
          <div className="flex justify-between"><span className="text-crt-dim">SAT OFFSET:</span><span>{selected.offset}</span></div>
          <div className="flex justify-between"><span className="text-crt-dim">VAULT ADDRESS:</span><span className="break-all text-right ml-2">{vaultAddress}</span></div>
          <div className="flex justify-between"><span className="text-crt-dim">VAULT VALUE:</span><span>{formatSats(vaultOutputValue)} sats ({formatBtc(vaultOutputValue)} BTC)</span></div>
          <div className="flex justify-between"><span className="text-crt-dim">FEE BUFFER:</span><span>{formatSats(feeBufferSats)} sats @ {effectiveFeeRate} sat/vB</span></div>
          <div className="flex justify-between"><span className="text-crt-dim">LOCK FEE RATE:</span><span>{effectiveFeeRate} sat/vB (mempool min {minFeeRate})</span></div>

          <div className="pt-2">
            <Button variant="primary" onClick={handleVault} disabled={busy || (mode === "simple" && !simpleAck)}>
              {busy ? "PROCESSING..." : "VAULT INSCRIPTION"}
            </Button>
          </div>

          {busy && <Loader text={step.toUpperCase()} variant="cursor" />}
          {step === "error" && <div className="text-crt-error">ERROR: {error}</div>}
          {step === "complete" && txid && (
            <div className="text-crt-ok">
              VAULTED. TXID: {txid.slice(0, 16)}...{" "}
              <a href={`https://mempool.space/tx/${txid}`} target="_blank" rel="noopener noreferrer" className="text-crt-bright">[MEMPOOL]</a>
            </div>
          )}
        </div>
      )}
        </>
      )}
    </div>
  );
}
