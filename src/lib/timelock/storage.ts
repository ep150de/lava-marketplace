import { TIMELOCK_LOCALSTORAGE_KEY } from "@/utils/constants";
import type { TimelockEncryptedContent } from "@/lib/nostr/timelock-schema";

/**
 * localStorage backup layer for timelock records.
 *
 * This provides a local cache/backup of timelock data so users don't
 * lose access to their timelock spending data if Nostr relays are unreachable.
 * The data stored here is NOT encrypted (it's local to the user's browser).
 */

/**
 * Get the storage key scoped to a specific owner address.
 */
function getStorageKey(ownerAddress: string): string {
  return `${TIMELOCK_LOCALSTORAGE_KEY}:${ownerAddress}`;
}

/**
 * Load all timelocks from localStorage for a given owner.
 */
export function loadTimelocks(ownerAddress: string): TimelockEncryptedContent[] {
  if (typeof window === "undefined") return [];

  try {
    const raw = localStorage.getItem(getStorageKey(ownerAddress));
    if (!raw) return [];
    return JSON.parse(raw) as TimelockEncryptedContent[];
  } catch (err) {
    console.warn("[TimelockStorage] Failed to load from localStorage:", err);
    return [];
  }
}

/**
 * Save a timelock to localStorage.
 * Deduplicates by lockTxid:lockVout, keeping the latest version.
 */
export function saveTimelock(
  ownerAddress: string,
  timelock: TimelockEncryptedContent
): void {
  if (typeof window === "undefined") return;

  try {
    const existing = loadTimelocks(ownerAddress);
    const key = `${timelock.lockTxid}:${timelock.lockVout}`;

    // Replace existing entry or add new
    const idx = existing.findIndex(
      (t) => `${t.lockTxid}:${t.lockVout}` === key
    );
    if (idx >= 0) {
      existing[idx] = timelock;
    } else {
      existing.push(timelock);
    }

    localStorage.setItem(getStorageKey(ownerAddress), JSON.stringify(existing));
  } catch (err) {
    console.warn("[TimelockStorage] Failed to save to localStorage:", err);
  }
}

/**
 * Update a timelock's status in localStorage.
 */
export function updateTimelockInStorage(
  ownerAddress: string,
  lockTxid: string,
  lockVout: number,
  updates: Partial<TimelockEncryptedContent>
): void {
  if (typeof window === "undefined") return;

  try {
    const existing = loadTimelocks(ownerAddress);
    const key = `${lockTxid}:${lockVout}`;
    const idx = existing.findIndex(
      (t) => `${t.lockTxid}:${t.lockVout}` === key
    );
    if (idx >= 0) {
      existing[idx] = { ...existing[idx], ...updates };
      localStorage.setItem(getStorageKey(ownerAddress), JSON.stringify(existing));
    }
  } catch (err) {
    console.warn("[TimelockStorage] Failed to update localStorage:", err);
  }
}

/**
 * Remove a timelock from localStorage.
 */
export function removeTimelockFromStorage(
  ownerAddress: string,
  lockTxid: string,
  lockVout: number
): void {
  if (typeof window === "undefined") return;

  try {
    const existing = loadTimelocks(ownerAddress);
    const key = `${lockTxid}:${lockVout}`;
    const filtered = existing.filter(
      (t) => `${t.lockTxid}:${t.lockVout}` !== key
    );
    localStorage.setItem(getStorageKey(ownerAddress), JSON.stringify(filtered));
  } catch (err) {
    console.warn("[TimelockStorage] Failed to remove from localStorage:", err);
  }
}

/**
 * Clear all timelocks from localStorage for a given owner.
 */
export function clearTimelocks(ownerAddress: string): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(getStorageKey(ownerAddress));
}

/**
 * Migrate timelock data from old ordinals address key to new payment address key.
 * 
 * This handles the case where users previously had data stored under their
 * ordinals address, but we now standardize on payment address for consistency
 * with Nostr key derivation.
 * 
 * @param paymentAddress - The current payment address (new key)
 * @param ordinalsAddress - The current ordinals address (old key to check)
 * @returns true if migration occurred, false otherwise
 */
export function migrateTimelockStorage(
  paymentAddress: string,
  ordinalsAddress: string
): boolean {
  if (typeof window === "undefined") return false;
  if (paymentAddress === ordinalsAddress) return false; // Same address, no migration needed

  try {
    const oldKey = getStorageKey(ordinalsAddress);
    const newKey = getStorageKey(paymentAddress);

    // Check if old data exists
    const oldData = localStorage.getItem(oldKey);
    if (!oldData) return false;

    // Load existing data from new key (if any)
    const newData = localStorage.getItem(newKey);
    const existingTimelocks: TimelockEncryptedContent[] = newData
      ? JSON.parse(newData)
      : [];

    // Parse old data
    const oldTimelocks: TimelockEncryptedContent[] = JSON.parse(oldData);

    // Merge: old data takes precedence for duplicates (by lockTxid:lockVout)
    const merged = [...existingTimelocks];
    for (const oldTimelock of oldTimelocks) {
      const key = `${oldTimelock.lockTxid}:${oldTimelock.lockVout}`;
      const existingIdx = merged.findIndex(
        (t) => `${t.lockTxid}:${t.lockVout}` === key
      );
      if (existingIdx >= 0) {
        // Keep the one with the latest createdAt
        if (oldTimelock.createdAt > merged[existingIdx].createdAt) {
          merged[existingIdx] = oldTimelock;
        }
      } else {
        merged.push(oldTimelock);
      }
    }

    // Save merged data to new key
    localStorage.setItem(newKey, JSON.stringify(merged));

    // Remove old key
    localStorage.removeItem(oldKey);

    console.log(
      `[TimelockStorage] Migrated ${oldTimelocks.length} timelocks from ordinals address to payment address`
    );

    return true;
  } catch (err) {
    console.warn("[TimelockStorage] Migration failed:", err);
    return false;
  }
}
