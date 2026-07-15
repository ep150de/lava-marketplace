"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useWallet } from "./useWallet";
import {
  deriveNostrKeypair,
  getNostrKeyDerivationMessage,
  queryTimelocks,
  subscribeEvents,
  parseTimelockEvent,
  type TimelockRecord,
} from "@/lib/nostr";
import { loadTimelocks, migrateTimelockStorage } from "@/lib/timelock/storage";
import type { TimelockEncryptedContent } from "@/lib/nostr/timelock-schema";
import { NOSTR_LISTING_KIND, NOSTR_LABEL_NAMESPACE, NOSTR_TIMELOCK_LABEL } from "@/utils/constants";
import { decrypt, getConversationKey } from "nostr-tools/nip44";
import { getPublicKey } from "nostr-tools";
import { onSyncMessage } from "@/lib/nostr";

// Subscription closer interface (matches nostr-tools SubCloser)
interface SubCloser {
  close: () => void;
}

/**
 * Hook for fetching and merging timelocks from Nostr relays + localStorage.
 *
 * Merges both sources, deduplicating by lockTxid:lockVout.
 * Nostr data takes precedence over localStorage (more authoritative).
 */
export function useTimelocks() {
  const { adapter, ordinalsAddress, paymentAddress } = useWallet();
  const [timelocks, setTimelocks] = useState<TimelockRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastSynced, setLastSynced] = useState<Date | null>(null);
  const subscriptionRef = useRef<SubCloser | null>(null);
  const nostrKeyRef = useRef<Uint8Array | null>(null);

  const fetchTimelocks = useCallback(async () => {
    if (!adapter || !ordinalsAddress || !paymentAddress) {
      setTimelocks([]);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      // Step 0: Migrate data from old ordinals address key to payment address key
      // This handles users who previously had data stored under ordinals address
      migrateTimelockStorage(paymentAddress, ordinalsAddress);

      // Step 1: Load from localStorage using payment address (consistent with Nostr key derivation)
      const localTimelocks = loadTimelocks(paymentAddress);

      // Convert localStorage entries to TimelockRecord format (no Nostr metadata)
      const localRecords: TimelockRecord[] = localTimelocks.map((t) => ({
        ...t,
        nostrEventId: "",
        nostrPubkey: "",
      }));

      // Show localStorage data immediately
      setTimelocks(localRecords);

      // Step 2: Try to fetch from Nostr (may fail if not signed yet)
      try {
        const nostrMessage = getNostrKeyDerivationMessage();
        const { signature: nostrSig } = await adapter.signMessage({
          address: paymentAddress,
          message: nostrMessage,
        });
        const { privateKey: nostrPrivateKey, publicKey: nostrPubkey } = deriveNostrKeypair(nostrSig);

        // Store the key for subscription use
        nostrKeyRef.current = nostrPrivateKey;

        const nostrTimelocks = await queryTimelocks(nostrPrivateKey);

        // Merge: Nostr takes precedence, localStorage fills gaps
        const merged = mergeTimelocks(nostrTimelocks, localRecords);
        setTimelocks(merged);
        setLastSynced(new Date());

        // Step 3: Set up WebSocket subscription for real-time updates
        // Close existing subscription if any
        if (subscriptionRef.current) {
          subscriptionRef.current.close();
        }

        const conversationKey = getConversationKey(nostrPrivateKey, nostrPubkey);

        const sub = subscribeEvents(
          {
            kinds: [NOSTR_LISTING_KIND],
            authors: [nostrPubkey],
            "#L": [NOSTR_LABEL_NAMESPACE],
            "#l": [NOSTR_TIMELOCK_LABEL],
          },
          (event) => {
            try {
              // Only process timelock events (check d-tag pattern)
              const dTag = event.tags.find((t) => t[0] === "d")?.[1];
              if (!dTag || !dTag.includes(":timelock:")) return;

              // Decrypt the content
              const decryptedContent = decrypt(event.content, conversationKey);
              const record = parseTimelockEvent(decryptedContent, event);

              if (record) {
                // Add to timelocks state (deduplicate by lockTxid:lockVout)
                setTimelocks((prev) => {
                  const key = `${record.lockTxid}:${record.lockVout}`;
                  const existing = prev.find(
                    (t) => `${t.lockTxid}:${t.lockVout}` === key
                  );
                  if (existing && existing.createdAt >= record.createdAt) {
                    return prev; // Keep existing if newer
                  }
                  const filtered = prev.filter(
                    (t) => `${t.lockTxid}:${t.lockVout}` !== key
                  );
                  return [record, ...filtered].sort((a, b) => b.createdAt - a.createdAt);
                });

                console.log(`[Nostr] New timelock received: ${record.lockTxid}:${record.lockVout}`);
              }
            } catch (err) {
              console.warn("[Nostr] Failed to process timelock event:", err);
            }
          },
          () => {
            console.log("[Nostr] Timelocks subscription EOSE (initial sync complete)");
            setLastSynced(new Date());
          }
        );

        subscriptionRef.current = sub;
      } catch (nostrErr) {
        console.warn("[useTimelocks] Nostr fetch failed, using localStorage only:", nostrErr);
        // Keep localStorage data if Nostr fails
      }
    } catch (err) {
      console.error("[useTimelocks] Failed to fetch timelocks:", err);
      setError(err instanceof Error ? err.message : "Failed to fetch timelocks");
    } finally {
      setLoading(false);
    }
  }, [adapter, ordinalsAddress, paymentAddress]);

  // Auto-fetch on mount and when wallet changes.
  // Calls fetchTimelocks() which loads localStorage immediately (no signing),
  // then prompts the wallet to sign the Nostr key derivation message and
  // queries Nostr relays to merge any remotely-stored timelocks. This ensures
  // a second device with the same wallet key can see timelocks created elsewhere.
  useEffect(() => {
    if (ordinalsAddress && adapter) {
      fetchTimelocks();
    } else {
      setTimelocks([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ordinalsAddress, adapter]);

  // Cleanup subscription on unmount
  useEffect(() => {
    return () => {
      if (subscriptionRef.current) {
        subscriptionRef.current.close();
        subscriptionRef.current = null;
      }
    };
  }, []);

  // Listen for broadcast messages from other tabs
  useEffect(() => {
    const unsubscribe = onSyncMessage((message) => {
      if (message.type === "timelock-created") {
        console.log("[BroadcastChannel] Timelock created in another tab:", message.lockTxid);
        // Refresh to get the new timelock
        fetchTimelocks();
      } else if (message.type === "timelock-unlocked") {
        console.log("[BroadcastChannel] Timelock unlocked in another tab:", message.lockTxid);
        // Update local state immediately
        setTimelocks((prev) =>
          prev.map((t) =>
            t.lockTxid === message.lockTxid && t.lockVout === message.lockVout
              ? { ...t, status: "unlocked", unlockTxid: message.unlockTxid }
              : t
          )
        );
      } else if (message.type === "refresh-timelocks") {
        console.log("[BroadcastChannel] Refresh timelocks requested");
        fetchTimelocks();
      }
    });

    return unsubscribe;
  }, [fetchTimelocks]);

  return {
    timelocks,
    loading,
    error,
    lastSynced,
    refetch: fetchTimelocks,
  };
}

/**
 * Merge Nostr and localStorage timelocks.
 * Deduplicates by lockTxid:lockVout. Nostr records take priority.
 */
function mergeTimelocks(
  nostrRecords: TimelockRecord[],
  localRecords: TimelockRecord[]
): TimelockRecord[] {
  const byKey = new Map<string, TimelockRecord>();

  // Add localStorage records first (lower priority)
  for (const record of localRecords) {
    const key = `${record.lockTxid}:${record.lockVout}`;
    byKey.set(key, record);
  }

  // Overwrite with Nostr records (higher priority)
  for (const record of nostrRecords) {
    const key = `${record.lockTxid}:${record.lockVout}`;
    byKey.set(key, record);
  }

  return Array.from(byKey.values()).sort((a, b) => b.createdAt - a.createdAt);
}
