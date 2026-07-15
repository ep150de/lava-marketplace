/**
 * BroadcastChannel for Multi-Tab Sync
 *
 * Allows multiple browser tabs to communicate with each other instantly
 * when listings or timelocks are created, cancelled, or updated.
 * This provides immediate sync across tabs without waiting for polling.
 */

const CHANNEL_NAME = "lava-marketplace-sync";

export type SyncMessage =
  | { type: "listing-created"; inscriptionId: string; eventId: string }
  | { type: "listing-cancelled"; inscriptionId: string; eventId: string }
  | { type: "timelock-created"; lockTxid: string; lockVout: number }
  | { type: "timelock-unlocked"; lockTxid: string; lockVout: number; unlockTxid: string }
  | { type: "refresh-listings" }
  | { type: "refresh-timelocks" };

let channel: BroadcastChannel | null = null;
const listeners: Set<(message: SyncMessage) => void> = new Set();

/**
 * Initialize the BroadcastChannel
 */
export function initBroadcastChannel(): void {
  if (typeof window === "undefined") return;
  if (channel) return; // Already initialized

  try {
    channel = new BroadcastChannel(CHANNEL_NAME);

    channel.onmessage = (event: MessageEvent<SyncMessage>) => {
      const message = event.data;
      console.log("[BroadcastChannel] Received message:", message.type);

      // Notify all listeners
      listeners.forEach((listener) => {
        try {
          listener(message);
        } catch (err) {
          console.warn("[BroadcastChannel] Listener error:", err);
        }
      });
    };

    console.log("[BroadcastChannel] Initialized");
  } catch (err) {
    console.warn("[BroadcastChannel] Failed to initialize:", err);
  }
}

/**
 * Send a message to all other tabs
 */
export function broadcastMessage(message: SyncMessage): void {
  if (!channel) {
    console.warn("[BroadcastChannel] Channel not initialized");
    return;
  }

  try {
    channel.postMessage(message);
    console.log("[BroadcastChannel] Sent message:", message.type);
  } catch (err) {
    console.warn("[BroadcastChannel] Failed to send message:", err);
  }
}

/**
 * Subscribe to messages from other tabs
 * @returns Unsubscribe function
 */
export function onSyncMessage(
  callback: (message: SyncMessage) => void
): () => void {
  listeners.add(callback);

  // Return unsubscribe function
  return () => {
    listeners.delete(callback);
  };
}

/**
 * Close the BroadcastChannel
 */
export function closeBroadcastChannel(): void {
  if (channel) {
    channel.close();
    channel = null;
    listeners.clear();
  }
}
