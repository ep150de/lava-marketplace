"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Loader } from "@/components/crt";
import {
  Badge,
  CopyButton,
  EmptyState,
  PageHeader,
  Panel,
  Skeleton,
  Stat,
  StatBar,
  Stepper,
  toast,
} from "@/components/ui";
import { useWallet } from "@/hooks/useWallet";
import { useInscriptions } from "@/hooks/useInscriptions";
import { useListings } from "@/hooks/useListings";
import { useFeeRate } from "@/hooks/useFeeRate";
import { useMarketplaceContext } from "@/context/MarketplaceContext";
import { getInscriptionPreviewUrl, isCollectionInscription, type InscriptionData } from "@/lib/ordinals";
import { assertTapscriptSignatureKey, finalizeMintReveal, buildCommitRecoveryFromEnvelope, buildCommitRecoveryPsbt, buildKeyPathSweepPsbt, deriveCommitForEnvelope, finalizeCommitRecovery, finalizeKeyPathSweep, findParentForCommit, tapleafMerkleRoot, type MintParent } from "@/lib/inscribe";
import { broadcastTxHex } from "@/lib/bitcoin/broadcast";
import { finalizePsbt } from "@/lib/psbt/finalize";
import {
  MINT_COLLECTION_NAME,
  MINT_END_BLOCK,
  MINT_POSTAGE_SATS,
  MINT_PRICE_SATS,
  MINT_RECOVERY_UI_ENABLED,
  WALL_DELEGATE_INSCRIPTION_ID,
} from "@/lib/mint/config";
import { formatSats, truncateInscriptionId } from "@/utils/format";
import { MIN_FEE_RATE } from "@/utils/constants";
import config from "../../../marketplace.config";

const RESUME_KEY = "wall-of-entropy-pending-mint";

interface PendingMint {
  version: 2;
  commitTxid: string;
  commitValueSats: number;
  metadata: unknown;
  requireCommitSignature?: boolean;
  parent?: MintParent;
  ordinalsAddress: string;
  ordinalsPublicKey: string;
  paymentAddress: string;
  paymentPublicKey: string;
  artistAddress: string;
  postageSats: number;
  artistFeeSats: number;
  feeRateSatVb: number;
}

interface LegacyPendingMint {
  commitTxid: string;
  revealPsbtBase64: string;
  parentUsed: boolean;
}

type Step =
  | "idle"
  | "building"
  | "signing-commit"
  | "broadcasting-commit"
  | "awaiting-commit"
  | "signing-reveal"
  | "broadcasting-reveal"
  | "complete"
  | "error";

const STEP_LABELS: Record<Step, string> = {
  idle: "READY",
  building: "BUILDING COMMIT + REVEAL",
  "signing-commit": "SIGN COMMIT IN WALLET",
  "broadcasting-commit": "BROADCASTING COMMIT",
  "awaiting-commit": "WAITING FOR COMMIT CONFIRMATION",
  "signing-reveal": "SIGN REVEAL IN WALLET",
  "broadcasting-reveal": "BROADCASTING REVEAL",
  complete: "MINT COMPLETE",
  error: "ERROR",
};

const MINT_STEPS = [
  { key: "connect", label: "CONNECT" },
  { key: "configure", label: "CONFIGURE" },
  { key: "review", label: "REVIEW" },
  { key: "commit", label: "COMMIT" },
  { key: "reveal", label: "REVEAL" },
  { key: "done", label: "DONE" },
];

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForConfirmation(txid: string, onTick: (n: number) => void): Promise<void> {
  for (let i = 0; i < 60; i++) {
    onTick(i);
    try {
      const res = await fetch(`https://mempool.space/api/tx/${txid}`, { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        if (data?.status?.confirmed) return;
      }
    } catch {
      // transient network error: keep waiting
    }
    await sleep(10000);
  }
  throw new Error("Commit not confirmed after 10 minutes. Use RESUME later.");
}

export default function MintPage() {
  const { connected, type: walletType, adapter, ordinalsAddress, ordinalsPublicKey, paymentAddress, paymentPublicKey } = useWallet();
  const { inscriptions, loading: inscriptionsLoading } = useInscriptions("all");
  const { getListingForInscription } = useListings("all");
  const { feeRates } = useFeeRate();
  const { blockHeight } = useMarketplaceContext();

  const [parentEnabled, setParentEnabled] = useState(false);
  const [selectedParent, setSelectedParent] = useState<InscriptionData | null>(null);
  const [parentQuery, setParentQuery] = useState("");
  const [collectionMap, setCollectionMap] = useState<Record<string, boolean>>({});
  const [showThumbnails, setShowThumbnails] = useState(false);
  const [previewLoaded, setPreviewLoaded] = useState(false);
  const [previewTimedOut, setPreviewTimedOut] = useState(false);

  const [step, setStep] = useState<Step>("idle");
  const [error, setError] = useState<string | null>(null);
  const [commitTxid, setCommitTxid] = useState<string | null>(null);
  const [revealTxid, setRevealTxid] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingMint | null>(null);
  const [legacyPending, setLegacyPending] = useState<LegacyPendingMint | null>(null);

  // Manual commit recovery (when the legacy record is gone)
  const [recoverCommitInput, setRecoverCommitInput] = useState("");
  const [recoverParentInput, setRecoverParentInput] = useState("");
  const [recoverStatus, setRecoverStatus] = useState<string | null>(null);
  const [recoverMatch, setRecoverMatch] = useState<{ commitTxid: string; parentInscriptionId?: string } | null>(null);
  const [signedRecoveryInput, setSignedRecoveryInput] = useState("");
  const [waitTick, setWaitTick] = useState(0);
  const [feeInfo, setFeeInfo] = useState<{ commit: number; reveal: number } | null>(null);
  const [fastReveal, setFastReveal] = useState(false);
  // SIGNED: owner signature in the commit leaf (no bearer window, parent OK).
  // COMPAT: bare envelope so Xverse can sign (bearer window, no parent).
  const [commitMode, setCommitMode] = useState<"signed" | "compat">("signed");
  const compatMode = commitMode === "compat";

  const [feePreset, setFeePreset] = useState<"economy" | "normal" | "fast" | "custom">("economy");
  const [customFee, setCustomFee] = useState("");

  const feeRate = useMemo(() => {
    if (feePreset === "custom") {
      const parsed = parseFloat(customFee);
      return Number.isFinite(parsed) ? parsed : 0;
    }
    if (!feeRates) return 1;
    if (feePreset === "fast") return feeRates.halfHour;
    if (feePreset === "normal") return feeRates.hour;
    return feeRates.economy;
  }, [feePreset, customFee, feeRates]);

  const feeRateError = useMemo(() => {
    if (feePreset !== "custom") return null;
    if (!customFee) return "Enter a fee rate";
    const parsed = parseFloat(customFee);
    if (!Number.isFinite(parsed)) return "Invalid number";
    if (parsed < MIN_FEE_RATE) return `Minimum ${MIN_FEE_RATE} sat/vB`;
    return null;
  }, [feePreset, customFee]);
  const mintClosed = blockHeight !== null && blockHeight >= MINT_END_BLOCK;
  const configured = Boolean(WALL_DELEGATE_INSCRIPTION_ID);
  // The reveal requires a tapscript script-path signature; Xverse does not support it.
  const walletCanSignTapscript = walletType !== "xverse";

  useEffect(() => {
    try {
      const raw = localStorage.getItem(RESUME_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as PendingMint | LegacyPendingMint;
      if ("version" in parsed && parsed.version === 2) {
        setPending(parsed);
      } else if ("revealPsbtBase64" in parsed && parsed.revealPsbtBase64) {
        // Legacy record: keep it so the stranded commit can be recovered.
        setLegacyPending(parsed);
      }
    } catch {
      // ignore
    }
  }, []);

  const savePending = useCallback((value: PendingMint | null) => {
    setPending(value);
    try {
      if (value) localStorage.setItem(RESUME_KEY, JSON.stringify(value));
      else localStorage.removeItem(RESUME_KEY);
    } catch {
      // ignore
    }
  }, []);

  const filteredParents = useMemo(() => {
    const query = parentQuery.trim().toLowerCase();
    if (!query) return inscriptions;
    return inscriptions.filter(
      (i) =>
        i.inscriptionId.toLowerCase().includes(query) ||
        String(i.inscriptionNumber).includes(query)
    );
  }, [inscriptions, parentQuery]);

  // Check collection membership once the parent option is enabled.
  // Reads on-chain reveal envelopes (mempool.space), not ordinals.com.
  useEffect(() => {
    if (!parentEnabled || inscriptions.length === 0) return;
    let cancelled = false;
    (async () => {
      for (const insc of inscriptions.slice(0, 40)) {
        if (cancelled) return;
        const eligible = await isCollectionInscription(insc);
        if (cancelled) return;
        setCollectionMap((prev) => ({ ...prev, [insc.inscriptionId]: eligible }));
      }
    })().catch(() => {});
    return () => { cancelled = true; };
  }, [parentEnabled, inscriptions]);

  const selectParent = useCallback(async (insc: InscriptionData) => {
    if (collectionMap[insc.inscriptionId] === false) {
      toast("Only lava lamps from this collection can be a parent", "error");
      return;
    }
    if (collectionMap[insc.inscriptionId] === true) {
      setSelectedParent(insc);
      return;
    }
    const eligible = await isCollectionInscription(insc);
    setCollectionMap((prev) => ({ ...prev, [insc.inscriptionId]: eligible }));
    if (eligible) setSelectedParent(insc);
    else toast("Only lava lamps from this collection can be a parent", "error");
  }, [collectionMap]);

  // Preview load timeout
  useEffect(() => {
    if (!selectedParent) return;
    setPreviewLoaded(false);
    setPreviewTimedOut(false);
    const timer = setTimeout(() => setPreviewTimedOut(true), 8000);
    return () => clearTimeout(timer);
  }, [selectedParent]);

  const currentStep = useMemo(() => {
    if (!connected) return 0;
    if (step === "complete") return 5;
    if (step === "signing-reveal" || step === "broadcasting-reveal") return 4;
    if (
      pending ||
      step === "signing-commit" ||
      step === "broadcasting-commit" ||
      step === "awaiting-commit"
    ) {
      return 3;
    }
    if (step === "building") return 2;
    return parentEnabled && !selectedParent ? 1 : 2;
  }, [connected, step, pending, parentEnabled, selectedParent]);

  const broadcastReveal = useCallback(
    async (params: PendingMint) => {
      if (!adapter) throw new Error("Wallet adapter unavailable");

      // Rebuild the reveal from the ACTUAL broadcast commit txid. Wallets may
      // change sequence/locktime while signing, so the unsigned-PSBT txid can
      // differ from what actually landed on-chain. The API verifies the commit
      // output on-chain before returning the reveal.
      const revealRes = await fetch("/api/mint/build-reveal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          delegateInscriptionId: WALL_DELEGATE_INSCRIPTION_ID,
          parent: params.parent,
          metadata: params.metadata,
          ordinalsAddress: params.ordinalsAddress,
          ordinalsPublicKey: params.ordinalsPublicKey,
          paymentAddress: params.paymentAddress,
          paymentPublicKey: params.paymentPublicKey,
          artistAddress: params.artistAddress,
          postageSats: params.postageSats,
          artistFeeSats: params.artistFeeSats,
          feeRateSatVb: params.feeRateSatVb,
          requireCommitSignature: params.requireCommitSignature !== false,
          commitTxid: params.commitTxid,
          verify: true,
        }),
      });
      const revealData = await revealRes.json();
      if (!revealRes.ok) throw new Error(revealData.error || "Failed to build reveal");

      // The parent must still be unspent.
      if (params.parent) {
        const spendRes = await fetch(
          `https://mempool.space/api/tx/${params.parent.txid}/outspend/${params.parent.vout}`,
          { cache: "no-store" }
        );
        if (spendRes.ok) {
          const spend = await spendRes.json();
          if (spend.spent) throw new Error("Parent inscription was moved. Cannot use it as a parent.");
        }
      }

      let signedReveal = revealData.revealPsbtBase64;
      if (revealData.revealSignInputs.length > 0) {
        setStep("signing-reveal");
        const signed = await adapter.signPsbt({
          psbt: signedReveal,
          signInputs: revealData.revealSignInputs,
          broadcast: false,
          autoFinalize: false,
        });
        signedReveal = signed.signedPsbt;
        if (params.requireCommitSignature !== false) {
          assertTapscriptSignatureKey(
            signedReveal,
            params.ordinalsPublicKey.length === 66 ? params.ordinalsPublicKey.slice(2) : params.ordinalsPublicKey
          );
        }
      }

      setStep("broadcasting-reveal");
      const rawTx = finalizeMintReveal(signedReveal);
      const txid = await broadcastTxHex(rawTx);
      setRevealTxid(txid);
      setCommitTxid(params.commitTxid);
      savePending(null);
      setStep("complete");
      toast("Wall of Entropy minted", "success");
    },
    [adapter, savePending]
  );

  const handleMint = useCallback(async () => {
    if (!adapter || !ordinalsAddress || !ordinalsPublicKey || !paymentAddress || !paymentPublicKey) return;
    if (mintClosed) return;

    setError(null);
    setRevealTxid(null);
    setFeeInfo(null);
    setStep("building");

    try {
      if (parentEnabled && selectedParent) {
        const eligible = await isCollectionInscription(selectedParent);
        if (!eligible) throw new Error("PARENT IS NOT A LAVA LAMP FROM THIS COLLECTION");
      }
      const parent = parentEnabled && selectedParent
        ? (() => {
            const [txid, vout] = selectedParent.output.split(":");
            return {
              inscriptionId: selectedParent.inscriptionId,
              txid,
              vout: parseInt(vout, 10),
              value: selectedParent.outputValue,
              offset: selectedParent.offset,
            };
          })()
        : undefined;

      const mintRequest = {
        delegateInscriptionId: WALL_DELEGATE_INSCRIPTION_ID,
        parent,
        metadata: { collection: MINT_COLLECTION_NAME },
        ordinalsAddress,
        ordinalsPublicKey,
        paymentAddress,
        paymentPublicKey,
        artistAddress: config.marketplace.feeAddress,
        postageSats: MINT_POSTAGE_SATS,
        artistFeeSats: MINT_PRICE_SATS,
        feeRateSatVb: feeRate,
        requireCommitSignature: !compatMode,
      };

      // Server builds the commit (same code, centralized like the competition).
      const commitRes = await fetch("/api/mint/build-commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(mintRequest),
      });
      const commitData = await commitRes.json();
      if (!commitRes.ok) throw new Error(commitData.error || "Failed to build commit");
      setFeeInfo({ commit: commitData.commitMinerFeeSats, reveal: commitData.revealMinerFeeSats });

      setStep("signing-commit");
      const commitSignRequest = {
        psbt: commitData.commitPsbtBase64,
        signInputs: commitData.commitSignInputs,
        broadcast: false,
        autoFinalize: true,
      };
      // Use the standard signPsbt path: Xverse mobile cannot decode the raw
      // signMultipleTransactions payload (extension-only API shape).
      const signedCommit = await adapter.signPsbt(commitSignRequest);

      // Finalize locally to learn the REAL commit txid before broadcasting.
      const finalizedCommit = finalizePsbt(signedCommit.signedPsbt);

      // Build and sign the reveal BEFORE broadcasting anything.
      const revealRes = await fetch("/api/mint/build-reveal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...mintRequest, commitTxid: finalizedCommit.txid }),
      });
      const revealData = await revealRes.json();
      if (!revealRes.ok) throw new Error(revealData.error || "Failed to build reveal");
      setFeeInfo({ commit: commitData.commitMinerFeeSats, reveal: revealData.revealMinerFeeSats });

      let signedReveal = revealData.revealPsbtBase64;
      if (revealData.revealSignInputs.length > 0) {
        setStep("signing-reveal");
        const signed = await adapter.signPsbt({
          psbt: signedReveal,
          signInputs: revealData.revealSignInputs,
          broadcast: false,
          autoFinalize: false,
        });
        signedReveal = signed.signedPsbt;
        if (!compatMode) {
          assertTapscriptSignatureKey(
            signedReveal,
            ordinalsPublicKey.length === 66 ? ordinalsPublicKey.slice(2) : ordinalsPublicKey
          );
        }
      }

      const pendingMint: PendingMint = {
        version: 2,
        commitTxid: finalizedCommit.txid,
        commitValueSats: commitData.commitValueSats,
        metadata: { collection: MINT_COLLECTION_NAME },
        requireCommitSignature: !compatMode,
        parent,
        ordinalsAddress,
        ordinalsPublicKey,
        paymentAddress,
        paymentPublicKey,
        artistAddress: config.marketplace.feeAddress,
        postageSats: MINT_POSTAGE_SATS,
        artistFeeSats: MINT_PRICE_SATS,
        feeRateSatVb: feeRate,
      };
      savePending(pendingMint);

      setStep("broadcasting-commit");
      await broadcastTxHex(finalizedCommit.txHex);
      setCommitTxid(finalizedCommit.txid);

      setStep("awaiting-commit");
      if (!fastReveal) await waitForConfirmation(finalizedCommit.txid, setWaitTick);

      setStep("broadcasting-reveal");
      const reveal = await broadcastTxHex(finalizeMintReveal(signedReveal));
      setRevealTxid(reveal);
      savePending(null);
      setStep("complete");
      toast("Wall of Entropy minted", "success");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Mint failed";
      setError(message);
      setStep("error");
      toast(message, "error");
    }
  }, [
    adapter, ordinalsAddress, ordinalsPublicKey, paymentAddress, paymentPublicKey,
    mintClosed, parentEnabled, selectedParent, feeRate, savePending, fastReveal, compatMode,
  ]);

  const handleResume = useCallback(async () => {
    if (!pending) return;
    if (!ordinalsAddress || ordinalsAddress !== pending.ordinalsAddress) {
      setError("Connect the same wallet that created this mint.");
      return;
    }
    setError(null);
    try {
      setCommitTxid(pending.commitTxid);
      setStep("awaiting-commit");
      await waitForConfirmation(pending.commitTxid, setWaitTick);
      await broadcastReveal(pending);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Resume failed";
      setError(message);
      setStep("error");
      toast(message, "error");
    }
  }, [pending, broadcastReveal, ordinalsAddress]);

  const handleRecoverCommit = useCallback(async () => {
    if (!legacyPending || !ordinalsAddress) return;
    setError(null);
    setStep("building");
    try {
      const built = await buildCommitRecoveryPsbt({
        commitTxid: legacyPending.commitTxid,
        legacyRevealPsbtBase64: legacyPending.revealPsbtBase64,
        destinationAddress: ordinalsAddress,
        feeRateSatVb: feeRate,
      });
      setStep("broadcasting-reveal");
      const rawTx = finalizeCommitRecovery(built.psbtBase64);
      const txid = await broadcastTxHex(rawTx);
      setRevealTxid(txid);
      setCommitTxid(legacyPending.commitTxid);
      localStorage.removeItem(RESUME_KEY);
      setLegacyPending(null);
      setStep("complete");
      toast(`Commit recovered: ${built.destinationValueSats} sats`, "success");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Commit recovery failed";
      setError(message);
      setStep("error");
      toast(message, "error");
    }
  }, [legacyPending, ordinalsAddress, feeRate]);

  const applyRecoveryMatch = useCallback(async (commitTxid: string, parentInscriptionId?: string) => {
    if (!ordinalsPublicKey || !ordinalsAddress) return;
    const sweep = await buildKeyPathSweepPsbt({
      commitTxid,
      ordinalsPublicKey,
      delegateInscriptionId: WALL_DELEGATE_INSCRIPTION_ID,
      metadata: { collection: MINT_COLLECTION_NAME },
      parentInscriptionId,
      destinationAddress: ordinalsAddress,
      feeRateSatVb: feeRate,
    });
    setRecoverMatch({ commitTxid, parentInscriptionId });
    setRecoverStatus(
      `MATCHED ${parentInscriptionId ? "PARENT " + truncateInscriptionId(parentInscriptionId) : "NO PARENT"}. ` +
        `SWEEP ${formatSats(sweep.destinationValueSats)} SATS (FEE ${formatSats(sweep.minerFeeSats)}).`
    );
  }, [ordinalsPublicKey, ordinalsAddress, feeRate]);

  const handleScanParent = useCallback(async () => {
    if (!recoverCommitInput.trim() || !ordinalsPublicKey || !ordinalsAddress) return;
    setRecoverStatus("SCANNING CANDIDATES...");
    setRecoverMatch(null);
    try {
      const candidates = [
        ...inscriptions.map((i) => i.inscriptionId),
        ...config.collection.parentInscriptionIds,
      ];
      const match = await findParentForCommit({
        commitTxid: recoverCommitInput.trim(),
        ordinalsPublicKey,
        delegateInscriptionId: WALL_DELEGATE_INSCRIPTION_ID,
        metadata: { collection: MINT_COLLECTION_NAME },
        candidateParentIds: candidates,
      });
      if (!match.matched) {
        setRecoverStatus(
          `NO MATCH IN ${match.tried} CANDIDATES. THE PARENT MAY HAVE LEFT YOUR WALLET; PASTE ITS ID BELOW.`
        );
        return;
      }
      await applyRecoveryMatch(recoverCommitInput.trim(), match.parentInscriptionId);
    } catch (err) {
      setRecoverStatus("ERROR: " + (err instanceof Error ? err.message : "scan failed"));
    }
  }, [recoverCommitInput, ordinalsPublicKey, ordinalsAddress, inscriptions, applyRecoveryMatch]);

  const handleTryParent = useCallback(async () => {
    if (!recoverCommitInput.trim()) return;
    setRecoverStatus("CHECKING PARENT...");
    setRecoverMatch(null);
    try {
      await applyRecoveryMatch(recoverCommitInput.trim(), recoverParentInput.trim() || undefined);
    } catch (err) {
      setRecoverStatus("ERROR: " + (err instanceof Error ? err.message : "no match"));
    }
  }, [recoverCommitInput, recoverParentInput, applyRecoveryMatch]);

  const handleKeyPathSweep = useCallback(async () => {
    if (!recoverMatch || !adapter || !ordinalsAddress || !ordinalsPublicKey) return;
    setRecoverStatus("REQUESTING KEY-PATH SIGNATURE...");
    try {
      const built = await buildKeyPathSweepPsbt({
        commitTxid: recoverMatch.commitTxid,
        ordinalsPublicKey,
        delegateInscriptionId: WALL_DELEGATE_INSCRIPTION_ID,
        metadata: { collection: MINT_COLLECTION_NAME },
        parentInscriptionId: recoverMatch.parentInscriptionId,
        destinationAddress: ordinalsAddress,
        feeRateSatVb: feeRate,
      });
      const signed = await adapter.signPsbt({
        psbt: built.psbtBase64,
        signInputs: [{ address: ordinalsAddress, index: 0, useTweakedSigner: true }],
        broadcast: false,
        autoFinalize: true,
      });
      const raw = finalizeKeyPathSweep(signed.signedPsbt);
      const txid = await broadcastTxHex(raw);
      setRecoverStatus(`RECOVERED: ${txid}`);
      setRecoverMatch(null);
      toast("Commit recovered", "success");
    } catch (err) {
      setRecoverStatus("ERROR: " + (err instanceof Error ? err.message : "wallet could not sign"));
    }
  }, [recoverMatch, adapter, ordinalsAddress, ordinalsPublicKey, feeRate]);

  const handleScriptPathSweep = useCallback(async () => {
    if (!recoverMatch || !adapter || !ordinalsAddress || !ordinalsPublicKey) return;
    setRecoverStatus("REQUESTING SCRIPT-PATH SIGNATURE...");
    try {
      const built = await buildCommitRecoveryFromEnvelope({
        commitTxid: recoverMatch.commitTxid,
        ordinalsPublicKey,
        delegateInscriptionId: WALL_DELEGATE_INSCRIPTION_ID,
        metadata: { collection: MINT_COLLECTION_NAME },
        parentInscriptionId: recoverMatch.parentInscriptionId,
        destinationAddress: ordinalsAddress,
        feeRateSatVb: feeRate,
      });
      const signed = await adapter.signPsbt({
        psbt: built.psbtBase64,
        signInputs: [{ address: ordinalsAddress, index: 0, useTweakedSigner: false }],
        broadcast: false,
        autoFinalize: false,
      });
      assertTapscriptSignatureKey(
        signed.signedPsbt,
        ordinalsPublicKey.length === 66 ? ordinalsPublicKey.slice(2) : ordinalsPublicKey
      );
      const raw = finalizeCommitRecovery(signed.signedPsbt);
      const txid = await broadcastTxHex(raw);
      setRecoverStatus(`RECOVERED: ${txid}`);
      setRecoverMatch(null);
      toast("Commit recovered", "success");
    } catch (err) {
      setRecoverStatus("ERROR: " + (err instanceof Error ? err.message : "wallet could not sign"));
    }
  }, [recoverMatch, adapter, ordinalsAddress, ordinalsPublicKey, feeRate]);

  const handleExportRecoveryPackage = useCallback(async () => {
    if (!recoverMatch || !ordinalsPublicKey) return;
    try {
      const derived = deriveCommitForEnvelope({
        ordinalsPublicKey,
        delegateInscriptionId: WALL_DELEGATE_INSCRIPTION_ID,
        metadata: { collection: MINT_COLLECTION_NAME },
        parentInscriptionId: recoverMatch.parentInscriptionId,
      });
      const sweep = await buildKeyPathSweepPsbt({
        commitTxid: recoverMatch.commitTxid,
        ordinalsPublicKey,
        delegateInscriptionId: WALL_DELEGATE_INSCRIPTION_ID,
        metadata: { collection: MINT_COLLECTION_NAME },
        parentInscriptionId: recoverMatch.parentInscriptionId,
        destinationAddress: ordinalsAddress!,
        feeRateSatVb: feeRate,
      });
      const xonly = ordinalsPublicKey.length === 66 ? ordinalsPublicKey.slice(2) : ordinalsPublicKey;
      const lines = [
        "LAVA COMMIT RECOVERY PACKAGE",
        "===========================",
        "",
        "COMMIT TXID:    " + recoverMatch.commitTxid,
        "COMMIT ADDRESS: " + derived.address,
        "OUTPUT SCRIPT:  " + derived.outputScriptHex,
        "MERKLE ROOT:    " + tapleafMerkleRoot(derived.script).toString("hex"),
        "TAPSCRIPT:      " + derived.script.toString("hex"),
        "CONTROL BLOCK:  " + "",
        "DESCRIPTOR HINT: tr(" + xonly + ",{" + derived.script.toString("hex") + "})",
        "",
        "KEY-PATH SWEEP PSBT (BASE64):",
        sweep.psbtBase64,
        "",
        "HOW TO SIGN OFFLINE (your key never touches a connected device):",
        "1. Import the PSBT into a signer that supports taproot key-path signing",
        "   with a merkle root (hardware wallet or air-gapped Bitcoin Core).",
        "2. The input carries tapInternalKey and tapMerkleRoot, so the signer can",
        "   derive the tweaked key.",
        "3. Paste the signed PSBT back into the mint page and broadcast it.",
      ];
      const blob = new Blob([lines.join("\n")], { type: "text/plain" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `lava-commit-recovery-${recoverMatch.commitTxid.slice(0, 8)}.txt`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setRecoverStatus("RECOVERY PACKAGE EXPORTED.");
    } catch (err) {
      setRecoverStatus("ERROR: " + (err instanceof Error ? err.message : "export failed"));
    }
  }, [recoverMatch, ordinalsPublicKey, ordinalsAddress, feeRate]);

  const handleImportSignedRecovery = useCallback(async () => {
    if (!signedRecoveryInput.trim()) return;
    setRecoverStatus("BROADCASTING...");
    try {
      const { txHex } = finalizePsbt(signedRecoveryInput.trim());
      const txid = await broadcastTxHex(txHex);
      setRecoverStatus(`RECOVERED: ${txid}`);
      toast("Commit recovered", "success");
    } catch (err) {
      setRecoverStatus("ERROR: " + (err instanceof Error ? err.message : "invalid signed PSBT"));
    }
  }, [signedRecoveryInput]);

  const busy = step !== "idle" && step !== "complete" && step !== "error";
  const blocksRemaining = blockHeight !== null ? Math.max(0, MINT_END_BLOCK - blockHeight) : null;

  if (!connected) {
    return (
      <div className="space-y-4">
        <PageHeader title="WALL OF ENTROPY : MINT" subtitle="DELEGATE EDITIONS / OPEN UNTIL BLOCK 1,000,000" />
        <Stepper steps={MINT_STEPS} current={0} />
        <EmptyState
          title="WALLET NOT CONNECTED"
          hint="Connect Xverse or Unisat to mint a delegate edition of the Wall of Entropy."
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="WALL OF ENTROPY : MINT"
        subtitle="DELEGATE EDITIONS OF THE 10x10 WALL / OPEN EDITION UNTIL BLOCK 1,000,000"
        actions={
          blocksRemaining !== null ? (
            <Badge tone={blocksRemaining < 1000 ? "danger" : "dim"}>
              {blocksRemaining.toLocaleString()} BLOCKS LEFT
            </Badge>
          ) : null
        }
      />

      <Stepper steps={MINT_STEPS} current={currentStep} />

      <StatBar>
        <Stat label="PRICE" value={`${formatSats(MINT_PRICE_SATS)} SATS`} />
        <Stat label="POSTAGE" value={`${formatSats(MINT_POSTAGE_SATS)} SATS`} />
        <Stat label="MINER FEES" value="PAID BY MINTER" tone="dim" hint={`${feeRate} sat/vB`} />
        <Stat label="MINT ENDS" value={`BLOCK ${MINT_END_BLOCK.toLocaleString()}`} />
      </StatBar>

      <Panel
        title="COMMIT MODE"
        tone={compatMode ? "warning" : "default"}
        right={<Badge tone={compatMode ? "warn" : "ok"}>{compatMode ? "BEARER COMMIT" : "SIGNED COMMIT"}</Badge>}
      >
        <div className="grid gap-2 md:grid-cols-2">
          <button
            onClick={() => setCommitMode("signed")}
            aria-pressed={!compatMode}
            className={`text-left border p-2 cursor-pointer transition-all ${
              !compatMode ? "border-crt text-crt bg-crt/10" : "border-crt-border text-crt-dim hover:border-crt-dim hover:text-crt"
            }`}
          >
            <div className="text-crt-bright text-[11px]">SIGNED COMMIT [DEFAULT]</div>
            <div className="text-[10px] mt-1 leading-relaxed">
              OWNER SIGNATURE IN THE LEAF. NO BEARER WINDOW. REQUIRES A WALLET THAT CAN SIGN THE
              TAPSCRIPT LEAF (UNISAT OR AN OFFLINE SIGNER). SUPPORTS PARENT MINTING.
            </div>
          </button>
          <button
            onClick={() => {
              setCommitMode("compat");
              setFastReveal(true);
              setParentEnabled(false);
              setSelectedParent(null);
            }}
            aria-pressed={compatMode}
            className={`text-left border p-2 cursor-pointer transition-all ${
              compatMode ? "border-crt text-crt bg-crt/10" : "border-crt-border text-crt-dim hover:border-crt-dim hover:text-crt"
            }`}
          >
            <div className="text-crt-bright text-[11px]">XVERSE COMPATIBILITY</div>
            <div className="text-[10px] mt-1 leading-relaxed">
              BARE ENVELOPE. XVERSE CAN SIGN. NO PARENT. THE COMMIT IS A BEARER OUTPUT DURING THE
              REVEAL WINDOW - FAST REVEAL IS ENABLED AND A COMPETITIVE FEE IS RECOMMENDED.
            </div>
          </button>
        </div>
      </Panel>

      <Panel title="MINER FEE RATE">
        <div className="flex flex-wrap items-center gap-1.5">
          {([
            { key: "economy", label: "ECONOMY", rate: feeRates?.economy ?? null },
            { key: "normal", label: "NORMAL", rate: feeRates?.hour ?? null },
            { key: "fast", label: "FAST", rate: feeRates?.halfHour ?? null },
            { key: "custom", label: "CUSTOM", rate: null },
          ] as const).map((preset) => (
            <button
              key={preset.key}
              onClick={() => setFeePreset(preset.key)}
              aria-pressed={feePreset === preset.key}
              className={`px-2 py-1 border font-mono text-[10px] uppercase tracking-wider cursor-pointer transition-all ${
                feePreset === preset.key
                  ? "border-crt text-crt bg-crt/10"
                  : "border-crt-border text-crt-dim hover:border-crt-dim hover:text-crt"
              }`}
            >
              {preset.label}
              {preset.rate !== null && <span className="ml-1 opacity-70">{preset.rate}</span>}
            </button>
          ))}
          {feePreset === "custom" && (
            <input
              type="text"
              inputMode="decimal"
              value={customFee}
              onChange={(e) => setCustomFee(e.target.value)}
              placeholder={`min ${MIN_FEE_RATE}`}
              aria-label="Custom fee rate in sat/vB"
              className="w-24 bg-transparent border border-crt-dim text-crt font-mono text-xs px-2 py-1 outline-none placeholder:text-crt-border"
            />
          )}
        </div>
        {feeRateError && <div className="text-crt-error text-[10px] mt-1">! {feeRateError}</div>}
        <div className="text-crt-dim text-[10px] mt-1">
          EFFECTIVE: {feeRate} SAT/VB. APPLIES TO THE COMMIT, THE REVEAL AND ANY PARENT INPUT.
        </div>
      </Panel>

      {!walletCanSignTapscript && (
        <Panel tone="warning">
          <div className="space-y-1">
            <div className="text-crt">XVERSE SIGNING CHECK</div>
            <div className="text-crt-dim text-[10px]">
              XVERSE HAS SIGNED TAPSCRIPT LEAVES ON OTHER PLATFORMS, BUT ITS DAPP API DOES NOT EXPOSE
              LEAF-SIGNING OPTIONS. IF THE REVEAL SIGNATURE IS REJECTED, THE MINT ABORTS BEFORE
              BROADCASTING - NO STRANDED COMMIT. FALLBACKS: UNISAT, AN OFFLINE SIGNER, OR XVERSE
              COMPATIBILITY MODE (BEARER COMMIT + FAST REVEAL).
            </div>
          </div>
        </Panel>
      )}
      {!configured && (
        <Panel tone="danger">
          <span className="text-crt-error">
            MINT NOT CONFIGURED: INSCRIBE THE WALL FIRST AND SET NEXT_PUBLIC_WALL_DELEGATE_INSCRIPTION_ID.
          </span>
        </Panel>
      )}
      {mintClosed && (
        <Panel tone="danger">
          <span className="text-crt-error">MINT CLOSED: BLOCK {MINT_END_BLOCK.toLocaleString()} REACHED.</span>
        </Panel>
      )}

      {MINT_RECOVERY_UI_ENABLED && legacyPending && step === "idle" && (
        <Panel title="LEGACY PENDING MINT" tone="warning">
          <div className="text-crt-dim mb-2 space-y-1">
            <div>COMMIT: {legacyPending.commitTxid}</div>
            <div className="text-[10px]">
              THIS MINT CANNOT BE RESUMED SAFELY, BUT ITS COMMIT OUTPUT IS UNSPENT AND CAN BE SWEPT BACK TO YOU.
              THE RECOVERY USES THE SCRIPT PATH, SO NO WALLET SIGNATURE IS NEEDED.
            </div>
          </div>
          <div className="flex gap-2">
            <Button variant="primary" size="sm" onClick={handleRecoverCommit}>RECOVER COMMIT</Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => { localStorage.removeItem(RESUME_KEY); setLegacyPending(null); }}
            >
              DISMISS
            </Button>
          </div>
        </Panel>
      )}

      {MINT_RECOVERY_UI_ENABLED && step === "idle" && (
        <Panel title="COMMIT RECOVERY (MANUAL)">
          <div className="text-crt-dim text-[10px] mb-2 leading-relaxed">
            USE THIS IF A FAILED MINT LEFT A COMMIT OUTPUT UNSPENT AND YOU NO LONGER HAVE THE PENDING RECORD.
            THE SCRIPT PATH IS DETERMINISTIC FROM YOUR ORDINALS KEY, THE WALL DELEGATE, THE METADATA AND THE PARENT.
          </div>
          <div className="flex flex-wrap gap-2 mb-2">
            <input
              value={recoverCommitInput}
              onChange={(e) => setRecoverCommitInput(e.target.value)}
              placeholder="commit txid"
              aria-label="Commit transaction ID to recover"
              className="flex-1 min-w-56 bg-transparent border border-crt-dim text-crt font-mono text-xs px-2 py-1.5 outline-none placeholder:text-crt-border"
            />
            <Button variant="ghost" size="sm" onClick={handleScanParent} disabled={!recoverCommitInput.trim()}>
              SCAN MY INSCRIPTIONS
            </Button>
          </div>
          <div className="flex flex-wrap gap-2 mb-2">
            <input
              value={recoverParentInput}
              onChange={(e) => setRecoverParentInput(e.target.value)}
              placeholder="parent inscription id (optional)"
              aria-label="Parent inscription ID used at mint time"
              className="flex-1 min-w-56 bg-transparent border border-crt-dim text-crt font-mono text-xs px-2 py-1.5 outline-none placeholder:text-crt-border"
            />
            <Button variant="ghost" size="sm" onClick={handleTryParent} disabled={!recoverCommitInput.trim()}>
              TRY THIS PARENT
            </Button>
          </div>
          {recoverStatus && <div className="text-crt text-[10px] break-all mb-2">{recoverStatus}</div>}
          {recoverMatch && (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                <Button variant="primary" size="sm" onClick={handleScriptPathSweep}>
                  SIGN SCRIPT-PATH SWEEP
                </Button>
                <Button variant="ghost" size="sm" onClick={handleKeyPathSweep}>
                  TRY KEY-PATH SWEEP
                </Button>
                <Button variant="ghost" size="sm" onClick={handleExportRecoveryPackage}>
                  EXPORT OFFLINE PACKAGE
                </Button>
              </div>
              <textarea
                value={signedRecoveryInput}
                onChange={(e) => setSignedRecoveryInput(e.target.value)}
                rows={3}
                placeholder="paste a signed PSBT here (signed on a hardware wallet or air-gapped machine)"
                aria-label="Signed recovery PSBT"
                className="w-full bg-transparent border border-crt-dim text-crt font-mono text-[10px] px-2 py-1.5 outline-none placeholder:text-crt-border break-all"
              />
              <Button
                variant="ghost"
                size="sm"
                onClick={handleImportSignedRecovery}
                disabled={!signedRecoveryInput.trim()}
              >
                BROADCAST SIGNED PSBT
              </Button>
            </div>
          )}
        </Panel>
      )}

      {pending && step === "idle" && (
        <Panel title="PENDING MINT" tone="warning">
          <div className="text-crt-dim mb-2">
            COMMIT {pending.commitTxid.slice(0, 12)}...
          </div>
          <div className="flex gap-2">
            <Button variant="primary" size="sm" onClick={handleResume}>RESUME REVEAL</Button>
            <Button variant="ghost" size="sm" onClick={() => savePending(null)}>DISCARD</Button>
          </div>
        </Panel>
      )}

      <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
        {/* Parent picker */}
        <Panel
          title="1 / PARENT (OPTIONAL)"
          right={
            <label className={`flex items-center gap-2 ${compatMode ? "text-crt-border cursor-not-allowed" : "text-crt cursor-pointer"}`}>
              <input
                type="checkbox"
                checked={parentEnabled}
                disabled={compatMode}
                onChange={(e) => {
                  setParentEnabled(e.target.checked);
                  if (!e.target.checked) setSelectedParent(null);
                }}
              />
              ENABLE
            </label>
          }
        >
          <p className="text-crt-dim text-[10px] mb-2 leading-relaxed">
            YOUR PARENT IS SPENT AND RETURNED TO YOU IN THE SAME TRANSACTION (EXACT VALUE), ALONGSIDE THE NEW CHILD.
            THIS MAKES THE MINT LARGER, SO FEES ARE HIGHER.
          </p>
          {compatMode && (
            <div className="border border-crt-border p-2 mb-2 text-[10px] text-crt">
              PARENT MINTING IS DISABLED IN XVERSE COMPATIBILITY MODE. IT REQUIRES THE SIGNATURE-GATED COMMIT
              (UNISAT OR AN OFFLINE SIGNER).
            </div>
          )}

          {parentEnabled ? (
            <>
              <input
                value={parentQuery}
                onChange={(e) => setParentQuery(e.target.value)}
                placeholder="SEARCH BY #NUMBER OR INSCRIPTION ID"
                aria-label="Search parent inscriptions"
                className="w-full bg-transparent border border-crt-dim text-crt font-mono text-xs px-2 py-1.5 outline-none placeholder:text-crt-border mb-2"
              />
              {inscriptionsLoading ? (
                <div className="space-y-1">
                  <Skeleton className="h-12" />
                  <Skeleton className="h-12" />
                  <Skeleton className="h-12" />
                </div>
              ) : filteredParents.length === 0 ? (
                <EmptyState title="NO INSCRIPTIONS FOUND" hint="Nothing in this wallet matches the search." />
              ) : (
                <>
                <div className="flex items-center justify-between mb-1 text-[10px]">
                  <span className="text-crt-dim">
                    {Object.values(collectionMap).filter(Boolean).length} LAVA LAMPS DETECTED
                  </span>
                  <label className="flex items-center gap-1 text-crt-dim cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showThumbnails}
                      onChange={(e) => setShowThumbnails(e.target.checked)}
                    />
                    SHOW THUMBNAILS (MAX 12)
                  </label>
                </div>
                <div className="max-h-64 overflow-y-auto ui-scroll space-y-1 pr-1">
                  {filteredParents.map((insc, i) => {
                    const listed = Boolean(getListingForInscription(insc.inscriptionId));
                    const active = selectedParent?.inscriptionId === insc.inscriptionId;
                    const inCollection = collectionMap[insc.inscriptionId];
                    return (
                      <button
                        key={insc.inscriptionId}
                        onClick={() => { if (!listed) void selectParent(insc); }}
                        disabled={listed || inCollection === false}
                        aria-pressed={active}
                        className={`w-full flex items-center gap-2 text-left px-2 py-1 border transition-all ${
                          listed || inCollection === false
                            ? "border-crt-border/20 text-crt-border cursor-not-allowed"
                            : active
                              ? "border-crt text-crt bg-crt/10 cursor-pointer"
                              : "border-crt-border/30 text-crt-dim hover:border-crt-dim hover:text-crt cursor-pointer"
                        }`}
                      >
                        {showThumbnails && i < 12 ? (
                          <span className="w-10 h-14 shrink-0 border border-crt-border/40 overflow-hidden bg-crt-bg">
                            <iframe
                              src={getInscriptionPreviewUrl(insc.inscriptionId)}
                              title={`Preview ${insc.inscriptionId}`}
                              loading="lazy"
                              sandbox="allow-scripts allow-same-origin"
                              className="w-full h-full pointer-events-none"
                            />
                          </span>
                        ) : (
                          <span
                            aria-hidden="true"
                            className="w-10 h-14 shrink-0 border border-crt-border/40 bg-crt-bg flex items-center justify-center text-crt text-lg"
                          >
                            &#9673;
                          </span>
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="block text-crt-bright">#{insc.inscriptionNumber}</span>
                          <span className="block text-crt-dim text-[10px] truncate">{insc.inscriptionId}</span>
                          <span className="block text-crt-dim text-[10px]">{formatSats(insc.outputValue)} SATS</span>
                        </span>
                        {listed && <Badge tone="danger">LISTED</Badge>}
                        {inCollection === false && <Badge tone="dim">NOT COLLECTION</Badge>}
                        {inCollection === true && <Badge tone="ok">LAVA</Badge>}
                        {active && !listed && <Badge tone="bright">PARENT</Badge>}
                      </button>
                    );
                  })}
                </div>
                </>
              )}
            </>
          ) : (
            <div className="text-crt-dim text-[10px]">NO PARENT: A PLAIN DELEGATE EDITION.</div>
          )}
        </Panel>

        {/* Selected parent preview */}
        <div className="lg:sticky lg:top-16 lg:self-start">
          <Panel title={selectedParent ? "SELECTED PARENT" : "PREVIEW"}>
            {selectedParent ? (
              <div className="space-y-2">
                <div className="relative border border-crt-border aspect-[3/8] max-h-72 overflow-hidden bg-crt-bg">
                  <iframe
                    src={getInscriptionPreviewUrl(selectedParent.inscriptionId)}
                    title={`Selected parent ${selectedParent.inscriptionId}`}
                    sandbox="allow-scripts allow-same-origin"
                    onLoad={() => { setPreviewLoaded(true); setPreviewTimedOut(false); }}
                    className="w-full h-full"
                  />
                  {!previewLoaded && !previewTimedOut && (
                    <div className="absolute inset-0 flex items-center justify-center bg-crt-bg/80">
                      <span className="text-crt-dim text-[10px] animate-pulse">LOADING PREVIEW...</span>
                    </div>
                  )}
                  {previewTimedOut && !previewLoaded && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-crt-bg/90 p-2 text-center">
                      <span className="text-crt-dim text-[10px]">PREVIEW SLOW OR UNAVAILABLE</span>
                      <a
                        href={`https://ordinals.com/inscription/${selectedParent.inscriptionId}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-crt-bright text-[10px] underline"
                      >
                        OPEN ON ORDINALS.COM
                      </a>
                    </div>
                  )}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-crt-bright">#{selectedParent.inscriptionNumber}</span>
                  <CopyButton value={selectedParent.inscriptionId} label="COPY ID" />
                </div>
                <div className="text-crt-dim text-[10px] break-all">{selectedParent.inscriptionId}</div>
                <div className="text-crt-dim text-[10px]">
                  {formatSats(selectedParent.outputValue)} SATS / RETURNED TO YOU AT OUTPUT 0
                </div>
                <Badge tone="ok">PARENT PRESERVED</Badge>
              </div>
            ) : (
              <div className="text-crt-dim text-[10px] leading-relaxed">
                ENABLE THE PARENT OPTION AND PICK A LAMP TO SEE ITS LIVE PREVIEW HERE.
              </div>
            )}
          </Panel>
        </div>
      </div>

      {/* Review */}
      <Panel title="2 / REVIEW">
        <dl className="space-y-1 mb-3">
          <div className="flex justify-between gap-2">
            <dt className="text-crt-dim">DELEGATE TARGET</dt>
            <dd className="text-right break-all">
              {WALL_DELEGATE_INSCRIPTION_ID ? truncateInscriptionId(WALL_DELEGATE_INSCRIPTION_ID) : "NOT SET"}
            </dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-crt-dim">PARENT</dt>
            <dd className="flex items-center gap-2">
              {parentEnabled && selectedParent ? `#${selectedParent.inscriptionNumber}` : "NONE"}
              {parentEnabled && selectedParent && <Badge tone="ok">VERIFIED LAVA</Badge>}
            </dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-crt-dim">METADATA</dt>
            <dd>{MINT_COLLECTION_NAME} / EDITION (RESERVED AT MINT)</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-crt-dim">YOU PAY</dt>
            <dd>{formatSats(MINT_PRICE_SATS + MINT_POSTAGE_SATS)} SATS + MINER FEES</dd>
          </div>
        </dl>

        {/* What you get */}
        <div className="border border-crt-border/40 p-2 mb-3">
          <div className="text-crt-dim mb-1 text-[10px]">WHAT YOU GET (DELEGATE CONTENT)</div>
          <div className="h-40 overflow-hidden bg-crt-bg border border-crt-border/30">
            <iframe
              src="/inscriptions/wall-of-entropy-10x10.html"
              title="Wall of Entropy preview"
              sandbox="allow-scripts allow-same-origin"
              loading="lazy"
              className="w-full h-full pointer-events-none"
            />
          </div>
          <div className="text-crt-dim text-[10px] mt-1 flex items-center gap-2 flex-wrap">
            <span>DELEGATE TARGET</span>
            <a
              href={`https://ordinals.com/inscription/${WALL_DELEGATE_INSCRIPTION_ID}`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-crt underline"
            >
              {truncateInscriptionId(WALL_DELEGATE_INSCRIPTION_ID)}
            </a>
            <CopyButton value={WALL_DELEGATE_INSCRIPTION_ID} label="COPY" />
          </div>
        </div>

        {/* Commit address explainer */}
        <div className="border border-crt-border/40 p-2 mb-3 text-[10px] leading-relaxed">
          <div className="text-crt-bright mb-1">ABOUT THE COMMIT ADDRESS</div>
          <div className="text-crt-dim">
            THE COMMIT IS A TEMPORARY TAPROOT OUTPUT DERIVED FROM <span className="text-crt">YOUR ORDINALS KEY</span>{" "}
            PLUS THE INSCRIPTION SCRIPT. IT IS NOT A CHANGE ADDRESS AND ONLY YOUR KEY CAN SPEND IT.
            THE FINISHED INSCRIPTION IS SENT TO YOUR ORDINALS ADDRESS, AND A PARENT IS RETURNED THERE TOO.
          </div>
        </div>

        {/* What happens */}
        <div className="border border-crt-border/40 p-2 mb-3 space-y-1 text-[10px]">
          <div className="text-crt-dim mb-1">WHAT HAPPENS WHEN YOU MINT</div>
          {parentEnabled && selectedParent && (
            <div className="flex justify-between gap-2">
              <span className="text-crt-dim">OUTPUT 0</span>
              <span className="text-green-500">YOUR PARENT LAMP RETURNS TO YOU ({formatSats(selectedParent.outputValue)} SATS)</span>
            </div>
          )}
          <div className="flex justify-between gap-2">
            <span className="text-crt-dim">OUTPUT {parentEnabled && selectedParent ? 1 : 0}</span>
            <span>{formatSats(MINT_POSTAGE_SATS)} SATS / NEW CHILD AT {truncateInscriptionId(ordinalsAddress ?? "")}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-crt-dim">OUTPUT {parentEnabled && selectedParent ? 2 : 1}</span>
            <span>{formatSats(MINT_PRICE_SATS)} SATS / ARTIST</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-crt-dim">MINER FEES</span>
            <span className="text-crt-dim">FROM YOUR WALLET UTXOS AT {feeRate} SAT/VB</span>
          </div>
          {feeInfo && (
            <div className="flex justify-between gap-2 border-t border-crt-border/30 pt-1">
              <span className="text-crt-dim">ACTUAL FEES</span>
              <span>COMMIT {formatSats(feeInfo.commit)} + REVEAL {formatSats(feeInfo.reveal)} SATS</span>
            </div>
          )}
        </div>

        <label className="flex items-start gap-2 text-[10px] text-crt-dim cursor-pointer mb-2">
          <input
            type="checkbox"
            checked={fastReveal}
            onChange={(e) => setFastReveal(e.target.checked)}
            className="mt-0.5"
          />
          <span>
            FAST REVEAL: BROADCAST THE REVEAL IMMEDIATELY, SPENDING THE UNCONFIRMED COMMIT.
            SAVES ~10 MINUTES BUT THE REVEAL DIES IF THE COMMIT IS DROPPED OR REPLACED.
          </span>
        </label>

        <Button
          variant="primary"
          onClick={handleMint}
          disabled={!configured || mintClosed || busy || Boolean(feeRateError) || feeRate <= 0 || (parentEnabled && !selectedParent)}
        >
          {busy ? STEP_LABELS[step] : "MINT WALL OF ENTROPY"}
        </Button>

        <div aria-live="polite" className="mt-2">
          {busy && (
            <div className="space-y-1">
              <Loader text={STEP_LABELS[step]} variant="cursor" />
              {step === "awaiting-commit" && (
                <div className="text-crt-dim text-[10px]">
                  COMMIT CONFIRMATION CHECK {waitTick + 1}/60 (ABOUT 10 MIN MAX)
                </div>
              )}
            </div>
          )}
          {step === "error" && <div className="text-crt-error">ERROR: {error}</div>}
          {step === "complete" && revealTxid && (
            <div className="text-green-500 space-y-1">
              <div>MINT COMPLETE!</div>
              <div className="flex items-center gap-2">
                <span>REVEAL {revealTxid.slice(0, 16)}...</span>
                <a href={`https://mempool.space/tx/${revealTxid}`} target="_blank" rel="noopener noreferrer" className="text-crt-bright">
                  [MEMPOOL]
                </a>
              </div>
            </div>
          )}
          {commitTxid && step !== "complete" && (
            <div className="text-crt-dim text-[10px]">
              COMMIT: {commitTxid.slice(0, 16)}...{" "}
              <a href={`https://mempool.space/tx/${commitTxid}`} target="_blank" rel="noopener noreferrer" className="text-crt">
                [MEMPOOL]
              </a>
            </div>
          )}
        </div>
      </Panel>

      <div className="border border-crt-border/50 p-2 text-[10px] text-crt-dim leading-relaxed">
        DELEGATE EDITIONS SHARE THE WALL INSCRIPTION&apos;S CONTENT. EACH EDITION IS UNIQUE BY ITS INSCRIPTION ID AND
        METADATA NUMBER. THE MINTED INSCRIPTION IS SENT TO YOUR ORDINALS ADDRESS. KEEP YOUR WALLET SEED SAFE.
      </div>
    </div>
  );
}
