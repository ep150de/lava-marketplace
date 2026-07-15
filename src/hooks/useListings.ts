"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import {
  queryListings,
  subscribeEvents,
  parseListingEvent,
  type ListingQueryScope,
  type ListingWithNostr,
} from "@/lib/nostr";
import { verifyUtxoUnspent } from "@/lib/psbt";
import { loadCachedListings, saveCachedListings, upsertCachedListing, removeCachedListing } from "@/lib/listings/storage";
import { NOSTR_LISTING_KIND, NOSTR_LABEL_NAMESPACE } from "@/utils/constants";
import { onSyncMessage } from "@/lib/nostr";

// Subscription closer interface (matches nostr-tools SubCloser)
interface SubCloser {
  close: () => void;
}

interface UseListingsOptions {
  /** Skip on-chain UTXO verification (for activity feed that needs all listings including sold). Default: false */
  skipUtxoVerification?: boolean;
}

/**
 * Hook for fetching and managing active listings from Nostr relays.
 * Applies "optimistic then filter" pattern: shows all Nostr listings immediately,
 * then async-verifies each listing's UTXO on-chain and removes spent ones.
 * @param scope - market scope filter (defaults to lava-lamps)
 * @param options - { skipUtxoVerification } to disable UTXO filtering (e.g. for activity page)
 */
export function useListings(scope: ListingQueryScope = "lava-lamps", options?: UseListingsOptions) {
  const [listings, setListings] = useState<ListingWithNostr[]>([]);
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const verifyAbortRef = useRef(0);
  const subscriptionRef = useRef<SubCloser | null>(null);

  const skipVerify = options?.skipUtxoVerification ?? false;

  const fetchListings = useCallback(async () => {
    try {
      setError(null);

      // Step 1: Load from localStorage cache (instant, no network)
      const cachedListings = loadCachedListings();

      // Show cached listings immediately if available
      if (cachedListings.length > 0) {
        setListings(cachedListings);
        setLoading(false);
      }

      // Step 2: Fetch from Nostr
      const results = await queryListings(scope);

      // Optimistic: show all listings immediately
      setListings(results);

      // Update cache with Nostr results
      if (results.length > 0) {
        saveCachedListings(results);
      }

      // Then verify UTXOs on-chain and filter out spent ones (unless skipped)
      if (!skipVerify && results.length > 0) {
        const verifyId = ++verifyAbortRef.current;
        setVerifying(true);

        try {
          const verifyResults = await Promise.allSettled(
            results.map(async (listing) => {
              const [txid, voutStr] = listing.utxo.split(":");
              const vout = parseInt(voutStr, 10);
              const unspent = await verifyUtxoUnspent(txid, vout);
              return { listing, unspent };
            })
          );

          // Only update if this is still the latest verify pass
          if (verifyAbortRef.current === verifyId) {
            const verified = verifyResults
              .filter(
                (r): r is PromiseFulfilledResult<{ listing: ListingWithNostr; unspent: boolean }> =>
                  r.status === "fulfilled" && r.value.unspent
              )
              .map((r) => r.value.listing);

            setListings(verified);
          }
        } catch (err) {
          console.error("UTXO verification error:", err);
          // On verification failure, keep the optimistic listings — better to show
          // a potentially-stale listing than to hide valid ones
        } finally {
          if (verifyAbortRef.current === verifyId) {
            setVerifying(false);
          }
        }
      }
    } catch (err) {
      console.error("Failed to fetch listings:", err);
      setError(err instanceof Error ? err.message : "Failed to fetch listings");
    } finally {
      setLoading(false);
    }
  }, [scope, skipVerify]);

  // Initial fetch
  useEffect(() => {
    fetchListings();
  }, [fetchListings]);

  // WebSocket subscription for real-time updates
  useEffect(() => {
    // Subscribe to new listing events
    const sub = subscribeEvents(
      {
        kinds: [NOSTR_LISTING_KIND],
        "#L": [NOSTR_LABEL_NAMESPACE],
      },
      (event) => {
        try {
          // Skip cancelled events
          const isCancelled = event.tags.some(
            (t) => t[0] === "status" && t[1] === "cancelled"
          );
          if (isCancelled || !event.content) return;

          // Parse the event
          const listing = parseListingEvent(event);

          // Filter by scope
          const listingScope = listing.marketScope === "lava-lamps" || listing.marketScope === "all-ordinals"
            ? listing.marketScope
            : listing.collectionSlug === "all-ordinals" ? "all-ordinals" : "lava-lamps";

          if (scope !== "all" && listingScope !== scope) return;

          const listingWithNostr: ListingWithNostr = {
            ...listing,
            nostrEventId: event.id,
            nostrPubkey: event.pubkey,
          };

          // Add to listings state (deduplicate by inscription ID)
          setListings((prev) => {
            const existing = prev.find((l) => l.inscriptionId === listingWithNostr.inscriptionId);
            if (existing && existing.listedAt >= listingWithNostr.listedAt) {
              return prev; // Keep existing if newer
            }
            const filtered = prev.filter((l) => l.inscriptionId !== listingWithNostr.inscriptionId);
            return [...filtered, listingWithNostr];
          });

          // Update cache
          upsertCachedListing(listingWithNostr);

          console.log(`[Nostr] New listing received: ${listingWithNostr.inscriptionId}`);
        } catch (err) {
          console.warn("[Nostr] Failed to parse listing event:", err);
        }
      },
      () => {
        console.log("[Nostr] Listings subscription EOSE (initial sync complete)");
      }
    );

    subscriptionRef.current = sub;

    // Cleanup subscription on unmount
    return () => {
      if (subscriptionRef.current) {
        subscriptionRef.current.close();
        subscriptionRef.current = null;
      }
    };
  }, [scope]);

  // Listen for broadcast messages from other tabs
  useEffect(() => {
    const unsubscribe = onSyncMessage((message) => {
      if (message.type === "listing-created") {
        console.log("[BroadcastChannel] Listing created in another tab:", message.inscriptionId);
        // Refresh to get the new listing from Nostr
        fetchListings();
      } else if (message.type === "listing-cancelled") {
        console.log("[BroadcastChannel] Listing cancelled in another tab:", message.inscriptionId);
        // Remove from local state immediately
        setListings((prev) => prev.filter((l) => l.inscriptionId !== message.inscriptionId));
        // Also remove from cache
        removeCachedListing(message.inscriptionId);
      } else if (message.type === "refresh-listings") {
        console.log("[BroadcastChannel] Refresh listings requested");
        fetchListings();
      }
    });

    return unsubscribe;
  }, [fetchListings]);

  /**
   * Verify a listing's UTXO is still unspent
   */
  const verifyListing = useCallback(
    async (listing: ListingWithNostr): Promise<boolean> => {
      const [txid, voutStr] = listing.utxo.split(":");
      const vout = parseInt(voutStr, 10);
      return verifyUtxoUnspent(txid, vout);
    },
    []
  );

  /**
   * Get listing for a specific inscription
   */
  const getListingForInscription = useCallback(
    (inscriptionId: string): ListingWithNostr | undefined => {
      return listings.find((l) => l.inscriptionId === inscriptionId);
    },
    [listings]
  );

  return {
    listings,
    loading,
    verifying,
    error,
    refreshListings: fetchListings,
    verifyListing,
    getListingForInscription,
  };
}
