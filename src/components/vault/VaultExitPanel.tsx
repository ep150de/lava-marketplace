"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Buffer } from "buffer";
import { Button, Loader } from "@/components/crt";
import { Badge, EmptyState, Panel } from "@/components/ui";
import { useWallet } from "@/hooks/useWallet";
import { useFeeRate } from "@/hooks/useFeeRate";
import { useMarketplaceContext } from "@/context/MarketplaceContext";
import {
  buildVaultScript,
  fetchMempoolMinimumFeeRate,
  type VaultScriptResult,
} from "@/lib/vault";
import {
  buildVaultExit,
  estimateVaultExit,
  finalizeVaultExit,
  parseRecoveryCard,
  type VaultExitUtxo,
} from "@/lib/psbt/create-vault-exit";
import { indexer } from "@/lib/ordinals";
import { broadcastTxHex } from "@/lib/bitcoin/broadcast";
import { isLocktimeExpired } from "@/lib/psbt/timelock-script";
import { formatSats, truncateInscriptionId } from "@/utils/format";

interface Candidate extends VaultExitUtxo {
  label?: string;
}

interface VaultCheck {
  vault: VaultScriptResult;
  candidates: Candidate[];
}

/**
 * Guided UNVAULT: recover an inscription from a P2WSH vault.
 *
 * Paste the recovery card text (or just the preimage hex), verify the vault
 * against the connected wallet, then exit.
 */
export default function VaultExitPanel() {
  const { connected, adapter, ordinalsAddress, ordinalsPublicKey } = useWallet();
  const { feeRates } = useFeeRate();
  const { blockHeight } = useMarketplaceContext();

  const [cardText, setCardText] = useState("");
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<VaultCheck | null>(null);
  const [candidateIndex, setCandidateIndex] = useState(0);
  const [minFeeRate, setMinFeeRate] = useState(1);
  const [emergency, setEmergency] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exitTxid, setExitTxid] = useState<string | null>(null);
  const [signedInput, setSignedInput] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetchMempoolMinimumFeeRate().then((r) => { if (!cancelled) setMinFeeRate(r); });
    return () => { cancelled = true; };
  }, []);

  const feeRate = useMemo(
    () => Math.max(feeRates?.economy ?? 1, minFeeRate),
    [feeRates, minFeeRate]
  );

  const parsed = useMemo(() => parseRecoveryCard(cardText), [cardText]);

  const emergencyAvailable = useMemo(() => {
    if (!check || check.vault.mode !== "standard" || !check.vault.recoveryLocktime) return false;
    return isLocktimeExpired(check.vault.recoveryLocktime, blockHeight ?? 0);
  }, [check, blockHeight]);

  const selectedCandidate = check?.candidates[candidateIndex] ?? null;

  const exitParams = useMemo(() => {
    if (!check || !selectedCandidate || !ordinalsAddress) return null;
    return {
      mode: check.vault.mode,
      witnessScriptHex: check.vault.witnessScriptHex,
      preimageHex: check.vault.preimageHex,
      vaultUtxo: selectedCandidate,
      destinationAddress: ordinalsAddress,
      feeRateSatVb: feeRate,
      recoveryLocktime: check.vault.recoveryLocktime,
      emergency: emergency && emergencyAvailable,
      currentBlockHeight: blockHeight,
    };
  }, [check, selectedCandidate, ordinalsAddress, feeRate, emergency, emergencyAvailable, blockHeight]);

  const estimate = useMemo(() => {
    if (!exitParams) return null;
    try {
      return estimateVaultExit(exitParams);
    } catch {
      return null;
    }
  }, [exitParams]);

  const handleCheck = useCallback(async () => {
    setError(null);
    setExitTxid(null);
    setSignedInput("");
    setCheck(null);
    setCandidateIndex(0);
    setEmergency(false);

    if (!ordinalsAddress || !ordinalsPublicKey) {
      setError("Connect your ordinals wallet first");
      return;
    }
    if (!parsed.preimageHex) {
      setError("No preimage found. Paste the recovery card text or the 64-character preimage hex.");
      return;
    }

    setChecking(true);
    try {
      const mode = parsed.mode ?? "standard";
      const preimage = Buffer.from(parsed.preimageHex, "hex");
      if (preimage.length !== 32) throw new Error("Preimage must be 32 bytes (64 hex characters)");

      if (mode === "standard" && !parsed.locktime) {
        throw new Error("The recovery card has no EXIT LOCKTIME");
      }

      const vault = buildVaultScript({
        mode,
        preimage,
        ownerPubkey: Buffer.from(ordinalsPublicKey, "hex"),
        recoveryLocktime: parsed.locktime,
      });

      if (parsed.vaultAddress && parsed.vaultAddress !== vault.address) {
        throw new Error(
          "This recovery card does not match the connected wallet's ordinals key. Connect the wallet that created the vault."
        );
      }
      if (parsed.scriptHash && parsed.scriptHash !== vault.witnessScriptHash) {
        throw new Error("Witness script hash mismatch");
      }

      // Try the indexer for inscriptions at the vault address.
      const candidates: Candidate[] = [];
      try {
        const page = await indexer.getInscriptionsByAddress(vault.address, 0, 50);
        for (const insc of page.list) {
          const [txid, vout] = insc.output.split(":");
          if (!txid || vout === undefined) continue;
          candidates.push({
            txid,
            vout: parseInt(vout, 10),
            value: insc.outputValue,
            offset: insc.offset,
            inscriptionId: insc.inscriptionId,
            label: `#${insc.inscriptionNumber}`,
          });
        }
      } catch {
        // fall through to mempool UTXOs
      }

      // Fallback: UTXOs at the vault address from mempool.space.
      if (candidates.length === 0) {
        const utxos = await indexer.getAddressUtxos(vault.address);
        for (const u of utxos) {
          candidates.push({
            txid: u.txid,
            vout: u.vout,
            value: u.satoshi,
            offset: 0,
          });
        }
      }

      if (candidates.length === 0) {
        throw new Error(`No unspent output found at the vault address ${vault.address}`);
      }

      setCheck({ vault, candidates });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Vault check failed");
    } finally {
      setChecking(false);
    }
  }, [ordinalsAddress, ordinalsPublicKey, parsed]);

  const handleExit = useCallback(async () => {
    if (!exitParams || !check || !adapter) return;
    setError(null);
    setExitTxid(null);
    setBusy(true);

    try {
      const built = buildVaultExit(exitParams);

      if (!built.requiresSignature && built.rawTxHex) {
        const txid = await broadcastTxHex(built.rawTxHex);
        setExitTxid(txid);
        return;
      }

      if (!built.psbtBase64) throw new Error("Failed to build exit PSBT");

      const signed = await adapter.signPsbt({
        psbt: built.psbtBase64,
        signInputs: [{ address: ordinalsAddress!, index: 0, useTweakedSigner: true }],
        broadcast: false,
        autoFinalize: false,
      });

      const finalized = finalizeVaultExit(signed.signedPsbt, {
        mode: check.vault.mode,
        preimageHex: check.vault.preimageHex,
        emergency: built.emergency,
      });
      const txid = await broadcastTxHex(finalized.rawTxHex);
      setExitTxid(txid);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Exit failed";
      setError(
        message +
          (check?.vault.mode === "standard"
            ? " Your wallet may not support signing P2WSH scripts. You can also sign the offline PSBT in a descriptor wallet."
            : "")
      );
    } finally {
      setBusy(false);
    }
  }, [exitParams, check, adapter, ordinalsAddress]);

  const handleManualBroadcast = useCallback(async () => {
    if (!signedInput.trim() || !check) return;
    setError(null);
    setBusy(true);
    try {
      const { Psbt } = await import("bitcoinjs-lib");
      const psbt = Psbt.fromBase64(signedInput.trim());
      const finalized = finalizeVaultExit(psbt.toBase64(), {
        mode: check.vault.mode,
        preimageHex: check.vault.preimageHex,
        emergency: emergency && emergencyAvailable,
      });
      const txid = await broadcastTxHex(finalized.rawTxHex);
      setExitTxid(txid);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Broadcast failed");
    } finally {
      setBusy(false);
    }
  }, [signedInput, check, emergency, emergencyAvailable]);

  if (!connected) {
    return (
      <EmptyState
        title="WALLET NOT CONNECTED"
        hint="Connect the ordinals wallet that created the vault to start an exit."
      />
    );
  }

  return (
    <div className="space-y-4">
      <Panel title="1 / RECOVERY DATA">
        <p className="text-crt-dim text-[10px] mb-2 leading-relaxed">
          PASTE YOUR RECOVERY CARD TEXT (FROM THE VAULT DOWNLOAD) OR JUST THE 64-CHARACTER PREIMAGE HEX.
          NOTHING SECRET LEAVES YOUR BROWSER EXCEPT THE FINAL TRANSACTION.
        </p>
        <textarea
          value={cardText}
          onChange={(e) => setCardText(e.target.value)}
          rows={5}
          placeholder="LAVA LAMPS QUANTUM VAULT RECOVERY CARD ... or 64-char preimage hex"
          aria-label="Recovery card text or preimage"
          className="w-full bg-transparent border border-crt-dim text-crt font-mono text-[10px] px-2 py-1.5 outline-none placeholder:text-crt-border"
        />
        {cardText.trim() && (
          <div className="mt-1 text-[10px] text-crt-dim">
            DETECTED: MODE {parsed.mode ? parsed.mode.toUpperCase() : "?"}
            {parsed.vaultAddress ? ` / VAULT ${truncateInscriptionId(parsed.vaultAddress)}` : ""}
            {parsed.locktime ? ` / EXIT LOCKTIME ${parsed.locktime}` : ""}
          </div>
        )}
        <div className="mt-2">
          <Button variant="primary" size="sm" onClick={handleCheck} disabled={checking || !cardText.trim()}>
            {checking ? "CHECKING..." : "CHECK VAULT"}
          </Button>
        </div>
      </Panel>

      {error && (
        <Panel tone="danger">
          <span className="text-crt-error">{error}</span>
        </Panel>
      )}

      {check && (
        <>
          <Panel
            title="2 / VAULT"
            tone="success"
            right={<Badge tone="ok">{check.vault.mode.toUpperCase()}</Badge>}
          >
            <div className="space-y-1 text-[10px] break-all">
              <div><span className="text-crt-dim">VAULT ADDRESS: </span><span className="text-crt-bright">{check.vault.address}</span></div>
              <div><span className="text-crt-dim">SCRIPT HASH:   </span>{check.vault.witnessScriptHash}</div>
              {check.vault.recoveryLocktime && (
                <div>
                  <span className="text-crt-dim">EMERGENCY EXIT: </span>
                  {new Date(check.vault.recoveryLocktime * 1000).toLocaleString()}{" "}
                  {emergencyAvailable ? <span className="text-crt-ok">AVAILABLE</span> : <span className="text-crt-dim">NOT YET</span>}
                </div>
              )}
            </div>

            <div className="text-crt-dim text-[10px] mt-3 mb-1">
              UNSPENT OUTPUTS FOUND ({check.candidates.length})
            </div>
            <div className="space-y-1">
              {check.candidates.map((c, i) => (
                <button
                  key={`${c.txid}:${c.vout}`}
                  onClick={() => setCandidateIndex(i)}
                  aria-pressed={candidateIndex === i}
                  className={`w-full text-left px-2 py-1 border text-[10px] cursor-pointer ${
                    candidateIndex === i
                      ? "border-crt text-crt bg-crt/10"
                      : "border-crt-border/30 text-crt-dim hover:border-crt-dim hover:text-crt"
                  }`}
                >
                  <span className="text-crt-bright">{c.label ?? "UTXO"}</span>
                  <span className="ml-2">{truncateInscriptionId(c.txid)}:{c.vout}</span>
                  <span className="ml-2">{formatSats(c.value)} SATS</span>
                </button>
              ))}
            </div>
          </Panel>

          {exitParams && estimate && (
            <Panel title="3 / REVIEW">
              <div className="space-y-1 text-[10px]">
                <div className="flex justify-between gap-2">
                  <span className="text-crt-dim">DESTINATION:</span>
                  <span className="break-all text-right">{ordinalsAddress}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-crt-dim">VAULT VALUE:</span>
                  <span>{formatSats(exitParams.vaultUtxo.value)} SATS</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-crt-dim">EXIT FEE ({feeRate} sat/vB):</span>
                  <span>{formatSats(estimate.minerFeeSats)} SATS</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-crt-dim">YOU RECEIVE:</span>
                  <span className="text-crt-bright">{formatSats(estimate.destinationValueSats)} SATS</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-crt-dim">WITNESS:</span>
                  <span>{estimate.emergency ? "OWNER KEY (EMERGENCY EXIT)" : check.vault.mode === "simple" ? "HASHLOCK PREIMAGE ONLY" : "PREIMAGE + OWNER SIGNATURE"}</span>
                </div>
              </div>

              {check.vault.mode === "standard" && (
                <div className="mt-2 text-[10px] text-crt-dim space-y-1">
                  {emergencyAvailable && (
                    <label className="flex items-center gap-2 text-crt cursor-pointer">
                      <input
                        type="checkbox"
                        checked={emergency}
                        onChange={(e) => setEmergency(e.target.checked)}
                      />
                      USE THE TIMELOCKED EMERGENCY EXIT BRANCH
                    </label>
                  )}
                </div>
              )}

              <div className="mt-3 flex flex-wrap gap-2">
                <Button variant="primary" onClick={handleExit} disabled={busy}>
                  {busy ? "EXITING..." : "EXIT VAULT"}
                </Button>
              </div>
              {busy && <Loader text="PROCESSING EXIT" variant="cursor" />}
            </Panel>
          )}

          {check.vault.mode === "standard" && (
            <Panel title="OFFLINE FALLBACK (DESCRIPTOR WALLET)">
              <div className="text-crt-dim text-[10px] mb-2 leading-relaxed">
                IF YOUR WALLET CANNOT SIGN P2WSH SCRIPTS, EXPORT THE UNSIGNED PSBT, SIGN IT IN A
                DESCRIPTOR-AWARE WALLET, AND PASTE THE SIGNED PSBT HERE.
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  if (!exitParams) return;
                  try {
                    const built = buildVaultExit(exitParams);
                    const text = built.psbtBase64 ?? "";
                    const blob = new Blob([text], { type: "text/plain" });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = `lava-vault-exit-${check.vault.address.slice(4, 12)}.psbt.txt`;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    URL.revokeObjectURL(url);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : "Could not build PSBT");
                  }
                }}
                disabled={!exitParams}
              >
                DOWNLOAD UNSIGNED EXIT PSBT
              </Button>
              <textarea
                value={signedInput}
                onChange={(e) => setSignedInput(e.target.value)}
                rows={3}
                placeholder="paste the signed PSBT here"
                aria-label="Signed exit PSBT"
                className="w-full mt-2 bg-transparent border border-crt-dim text-crt font-mono text-[10px] px-2 py-1.5 outline-none placeholder:text-crt-border break-all"
              />
              <Button
                variant="ghost"
                size="sm"
                onClick={handleManualBroadcast}
                disabled={!signedInput.trim() || busy}
              >
                BROADCAST SIGNED PSBT
              </Button>
            </Panel>
          )}

          {exitTxid && (
            <Panel title="EXIT COMPLETE" tone="success">
              <div className="text-crt-ok space-y-1">
                <div>EXIT BROADCAST: {exitTxid}</div>
                <a
                  href={`https://mempool.space/tx/${exitTxid}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-crt-bright underline"
                >
                  [ VIEW ON MEMPOOL ]
                </a>
              </div>
            </Panel>
          )}
        </>
      )}
    </div>
  );
}
