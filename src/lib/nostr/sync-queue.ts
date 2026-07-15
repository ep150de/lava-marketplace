import { publishEvent, type NostrFilter } from "./client";
import type { EventTemplate } from "nostr-tools";

/**
 * Sync Queue for Failed Nostr Publishes
 *
 * When a Nostr publish fails (e.g., relay down, network issue), the event
 * is queued and retried in the background with exponential backoff.
 * This ensures critical updates (like timelock status changes) eventually sync.
 */

const SYNC_QUEUE_KEY = "lava-nostr-sync-queue";
const MAX_RETRIES = 5;
const BASE_DELAY_MS = 5000; // 5 seconds
const MAX_DELAY_MS = 300000; // 5 minutes

interface QueuedEvent {
  id: string;
  eventTemplate: EventTemplate;
  privateKeyHex: string;
  attempts: number;
  nextRetryAt: number;
  createdAt: number;
}

/**
 * Get the sync queue from localStorage
 */
function getQueue(): QueuedEvent[] {
  if (typeof window === "undefined") return [];

  try {
    const raw = localStorage.getItem(SYNC_QUEUE_KEY);
    if (!raw) return [];
    return JSON.parse(raw) as QueuedEvent[];
  } catch (err) {
    console.warn("[SyncQueue] Failed to load queue:", err);
    return [];
  }
}

/**
 * Save the sync queue to localStorage
 */
function saveQueue(queue: QueuedEvent[]): void {
  if (typeof window === "undefined") return;

  try {
    localStorage.setItem(SYNC_QUEUE_KEY, JSON.stringify(queue));
  } catch (err) {
    console.warn("[SyncQueue] Failed to save queue:", err);
  }
}

/**
 * Generate a unique ID for a queued event
 */
function generateQueueId(): string {
  return `queue_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
}

/**
 * Calculate the next retry time using exponential backoff
 */
function calculateNextRetry(attempts: number): number {
  const delay = Math.min(BASE_DELAY_MS * Math.pow(2, attempts), MAX_DELAY_MS);
  return Date.now() + delay;
}

/**
 * Add a failed event to the sync queue
 */
export function queueFailedPublish(
  eventTemplate: EventTemplate,
  privateKey: Uint8Array
): void {
  const queue = getQueue();

  const queuedEvent: QueuedEvent = {
    id: generateQueueId(),
    eventTemplate,
    privateKeyHex: Buffer.from(privateKey).toString("hex"),
    attempts: 0,
    nextRetryAt: calculateNextRetry(0),
    createdAt: Date.now(),
  };

  queue.push(queuedEvent);
  saveQueue(queue);

  console.log(`[SyncQueue] Queued failed publish: ${queuedEvent.id}`);

  // Start processing the queue
  processQueue();
}

/**
 * Process the sync queue, retrying failed publishes
 */
export async function processQueue(): Promise<void> {
  const queue = getQueue();
  const now = Date.now();

  // Filter to events that are ready for retry
  const readyEvents = queue.filter((e) => e.nextRetryAt <= now);

  if (readyEvents.length === 0) {
    // Schedule next check
    const nextEvent = queue.reduce((earliest, e) =>
      e.nextRetryAt < earliest.nextRetryAt ? e : earliest
    , queue[0]);

    if (nextEvent) {
      const delay = nextEvent.nextRetryAt - now;
      setTimeout(() => processQueue(), Math.min(delay, 60000));
    }
    return;
  }

  console.log(`[SyncQueue] Processing ${readyEvents.length} queued events`);

  const remainingQueue: QueuedEvent[] = [];

  for (const queuedEvent of queue) {
    // Skip events not ready yet
    if (queuedEvent.nextRetryAt > now) {
      remainingQueue.push(queuedEvent);
      continue;
    }

    // Skip events that have exceeded max retries
    if (queuedEvent.attempts >= MAX_RETRIES) {
      console.warn(`[SyncQueue] Event ${queuedEvent.id} exceeded max retries, removing`);
      continue;
    }

    try {
      const privateKey = new Uint8Array(Buffer.from(queuedEvent.privateKeyHex, "hex"));
      await publishEvent(queuedEvent.eventTemplate, privateKey);
      console.log(`[SyncQueue] Successfully published queued event: ${queuedEvent.id}`);
    } catch (err) {
      console.warn(`[SyncQueue] Retry failed for ${queuedEvent.id}:`, err);

      // Update attempts and next retry time
      queuedEvent.attempts += 1;
      queuedEvent.nextRetryAt = calculateNextRetry(queuedEvent.attempts);

      if (queuedEvent.attempts < MAX_RETRIES) {
        remainingQueue.push(queuedEvent);
      } else {
        console.warn(`[SyncQueue] Event ${queuedEvent.id} exceeded max retries, removing`);
      }
    }
  }

  saveQueue(remainingQueue);

  // Schedule next check if there are still events in the queue
  if (remainingQueue.length > 0) {
    const nextEvent = remainingQueue.reduce((earliest, e) =>
      e.nextRetryAt < earliest.nextRetryAt ? e : earliest
    , remainingQueue[0]);

    const delay = nextEvent.nextRetryAt - Date.now();
    setTimeout(() => processQueue(), Math.min(delay, 60000));
  }
}

/**
 * Get the current queue status
 */
export function getQueueStatus(): {
  total: number;
  pending: number;
  ready: number;
} {
  const queue = getQueue();
  const now = Date.now();

  return {
    total: queue.length,
    pending: queue.filter((e) => e.nextRetryAt > now).length,
    ready: queue.filter((e) => e.nextRetryAt <= now).length,
  };
}

/**
 * Clear the sync queue
 */
export function clearQueue(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(SYNC_QUEUE_KEY);
}

/**
 * Start the sync queue processor on app load
 */
export function initSyncQueue(): void {
  // Process queue on init
  processQueue();

  // Also process on visibility change (when user returns to tab)
  if (typeof window !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        processQueue();
      }
    });
  }
}
