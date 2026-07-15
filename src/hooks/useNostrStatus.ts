"use client";

import { useState, useEffect, useCallback } from "react";
import { connectToRelays } from "@/lib/nostr";

export interface NostrConnectionStatus {
  connected: boolean;
  relayCount: number;
  lastChecked: Date | null;
  error: string | null;
}

/**
 * Hook for tracking Nostr relay connection status
 */
export function useNostrStatus(): NostrConnectionStatus & {
  checkConnection: () => Promise<void>;
} {
  const [status, setStatus] = useState<NostrConnectionStatus>({
    connected: false,
    relayCount: 0,
    lastChecked: null,
    error: null,
  });

  const checkConnection = useCallback(async () => {
    try {
      const relays = await connectToRelays();
      setStatus({
        connected: relays.length > 0,
        relayCount: relays.length,
        lastChecked: new Date(),
        error: null,
      });
    } catch (err) {
      setStatus({
        connected: false,
        relayCount: 0,
        lastChecked: new Date(),
        error: err instanceof Error ? err.message : "Failed to connect to relays",
      });
    }
  }, []);

  // Check connection on mount
  useEffect(() => {
    checkConnection();
  }, [checkConnection]);

  return {
    ...status,
    checkConnection,
  };
}
