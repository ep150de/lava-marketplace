"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useListings } from "./useListings";
import indexer from "@/lib/ordinals/indexer";
import type { ListingWithNostr } from "@/lib/nostr";

export type ActivityEventType = "LIST" | "SOLD";

export interface SaleDetails {
  buyerAddress?: string;
  txid: string;
  fee?: number;
  blockHeight?: number;
}

export interface ActivityEvent {
  type: ActivityEventType;
  listing: ListingWithNostr;
  /** Unix timestamp (seconds) — listedAt for LIST events, blockTime for SOLD events */
  timestamp: number;
  /** Sale details (only for SOLD events) */
  saleDetails?: SaleDetails;
}

/**
 * Hook for building an activity feed from Nostr listings + on-chain UTXO state.
 *
 * Fetches ALL listings (including spent ones) via useListings with skipUtxoVerification,
 * then batch-checks each listing's UTXO to annotate as LIST (active) or SOLD (spent).
 *
 * For SOLD events, fetches the spending transaction to get:
 * - Actual sale timestamp (block time)
 * - Buyer address (from transaction outputs)
 * - Transaction fee
 * - Block height
 */
export function useActivity() {
  const { listings: allListings, loading, error, refreshListings } = useListings(
    undefined,
    { skipUtxoVerification: true }
  );

  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [verifying, setVerifying] = useState(false);
  const verifyAbortRef = useRef(0);

  const annotateListings = useCallback(async (listings: ListingWithNostr[]) => {
    if (listings.length === 0) {
      setEvents([]);
      return;
    }

    // Immediately show all as LIST events while verifying
    setEvents(
      listings.map((listing) => ({
        type: "LIST" as ActivityEventType,
        listing,
        timestamp: listing.listedAt,
      }))
    );

    const verifyId = ++verifyAbortRef.current;
    setVerifying(true);

    try {
      const results = await Promise.allSettled(
        listings.map(async (listing) => {
          const [txid, voutStr] = listing.utxo.split(":");
          const vout = parseInt(voutStr, 10);
          const spendInfo = await indexer.getUtxoSpendInfo(txid, vout);
          return { listing, spendInfo };
        })
      );

      if (verifyAbortRef.current !== verifyId) return;

      const annotatedEvents: ActivityEvent[] = [];

      for (const result of results) {
        if (result.status !== "fulfilled") continue;
        const { listing, spendInfo } = result.value;

        // Always add the LIST event
        annotatedEvents.push({
          type: "LIST",
          listing,
          timestamp: listing.listedAt,
        });

        // If the UTXO is spent, also add a SOLD event with details
        if (spendInfo?.spent && spendInfo.spendingTxid) {
          let saleDetails: SaleDetails | undefined;

          // Fetch spending transaction details for buyer address and fee
          try {
            const spendingTx = await indexer.getTransaction(spendInfo.spendingTxid);
            
            // Find buyer address - typically the first output that's not the seller
            // In a marketplace sale, the inscription goes to buyer, payment goes to seller
            const buyerAddress = spendingTx.vout.find(
              (out) => out.scriptpubkey_address && out.scriptpubkey_address !== listing.sellerAddress
            )?.scriptpubkey_address;

            saleDetails = {
              txid: spendInfo.spendingTxid,
              buyerAddress,
              fee: spendingTx.fee,
              blockHeight: spendInfo.blockHeight,
            };
          } catch (err) {
            console.warn(`Failed to fetch spending tx ${spendInfo.spendingTxid}:`, err);
            saleDetails = {
              txid: spendInfo.spendingTxid,
              blockHeight: spendInfo.blockHeight,
            };
          }

          annotatedEvents.push({
            type: "SOLD",
            listing,
            // Use block time if available, otherwise fall back to listedAt
            timestamp: spendInfo.blockTime ?? listing.listedAt,
            saleDetails,
          });
        }
      }

      // Sort by timestamp descending, with SOLD events after their LIST event
      // (for same timestamp, SOLD comes first so it appears higher in the feed)
      annotatedEvents.sort((a, b) => {
        if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp;
        // Same timestamp: SOLD before LIST so it shows as more recent
        if (a.type === "SOLD" && b.type === "LIST") return -1;
        if (a.type === "LIST" && b.type === "SOLD") return 1;
        return 0;
      });

      setEvents(annotatedEvents);
    } catch (err) {
      console.error("Activity UTXO annotation error:", err);
      // On failure, keep the LIST-only events (already set above)
    } finally {
      if (verifyAbortRef.current === verifyId) {
        setVerifying(false);
      }
    }
  }, []);

  useEffect(() => {
    annotateListings(allListings);
  }, [allListings, annotateListings]);

  return {
    events,
    loading,
    verifying,
    error,
    refreshActivity: refreshListings,
  };
}
