import { LISTING_LOCALSTORAGE_KEY } from "@/utils/constants";
import type { ListingWithNostr } from "@/lib/nostr/query-listings";

/**
 * localStorage cache layer for marketplace listings.
 *
 * This provides a local cache of listing data so users can see listings
 * immediately on page load, even if Nostr relays are slow or unreachable.
 * The cache is updated when new listings are fetched from Nostr.
 */

/**
 * Get the storage key for listings cache.
 * Note: Listings are global (not per-user), so no address suffix needed.
 */
function getStorageKey(): string {
  return LISTING_LOCALSTORAGE_KEY;
}

/**
 * Load all cached listings from localStorage.
 */
export function loadCachedListings(): ListingWithNostr[] {
  if (typeof window === "undefined") return [];

  try {
    const raw = localStorage.getItem(getStorageKey());
    if (!raw) return [];
    return JSON.parse(raw) as ListingWithNostr[];
  } catch (err) {
    console.warn("[ListingCache] Failed to load from localStorage:", err);
    return [];
  }
}

/**
 * Save listings to localStorage cache.
 * Deduplicates by inscription ID, keeping the most recent per inscription.
 */
export function saveCachedListings(listings: ListingWithNostr[]): void {
  if (typeof window === "undefined") return;

  try {
    // Deduplicate by inscription ID, keeping most recent
    const byInscription = new Map<string, ListingWithNostr>();
    for (const listing of listings) {
      const existing = byInscription.get(listing.inscriptionId);
      if (!existing || listing.listedAt > existing.listedAt) {
        byInscription.set(listing.inscriptionId, listing);
      }
    }

    const deduplicated = Array.from(byInscription.values());
    localStorage.setItem(getStorageKey(), JSON.stringify(deduplicated));
  } catch (err) {
    console.warn("[ListingCache] Failed to save to localStorage:", err);
  }
}

/**
 * Add or update a single listing in the cache.
 */
export function upsertCachedListing(listing: ListingWithNostr): void {
  if (typeof window === "undefined") return;

  try {
    const existing = loadCachedListings();
    const idx = existing.findIndex(
      (l) => l.inscriptionId === listing.inscriptionId
    );

    if (idx >= 0) {
      // Only update if newer
      if (listing.listedAt > existing[idx].listedAt) {
        existing[idx] = listing;
      }
    } else {
      existing.push(listing);
    }

    saveCachedListings(existing);
  } catch (err) {
    console.warn("[ListingCache] Failed to upsert listing:", err);
  }
}

/**
 * Remove a listing from the cache by inscription ID.
 */
export function removeCachedListing(inscriptionId: string): void {
  if (typeof window === "undefined") return;

  try {
    const existing = loadCachedListings();
    const filtered = existing.filter((l) => l.inscriptionId !== inscriptionId);
    saveCachedListings(filtered);
  } catch (err) {
    console.warn("[ListingCache] Failed to remove listing:", err);
  }
}

/**
 * Clear all cached listings.
 */
export function clearCachedListings(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(getStorageKey());
}
