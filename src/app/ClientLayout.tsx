"use client";

import React, { useState, useEffect } from "react";
import { WalletProvider } from "@/context/WalletContext";
import { MarketplaceProvider } from "@/context/MarketplaceContext";
import { CRTScreen, StatusBar } from "@/components/crt";
import { Toaster } from "@/components/ui";
import { Header, Nav, Footer } from "@/components/layout";
import { ConnectButton, WalletModal } from "@/components/wallet";
import { useWalletContext } from "@/context/WalletContext";
import { useMarketplaceContext } from "@/context/MarketplaceContext";
import { useNostrStatus } from "@/hooks/useNostrStatus";
import { initSyncQueue, initBroadcastChannel } from "@/lib/nostr";
import config from "../../marketplace.config";

function InnerLayout({ children }: { children: React.ReactNode }) {
  const [walletModalOpen, setWalletModalOpen] = useState(false);
  const { connected, type, ordinalsAddress } = useWalletContext();
  const { blockHeight } = useMarketplaceContext();
  const { connected: nostrConnected, relayCount: nostrRelayCount } = useNostrStatus();

  // Initialize the Nostr sync queue and broadcast channel on app load
  useEffect(() => {
    initSyncQueue();
    initBroadcastChannel();
  }, []);

  return (
    <CRTScreen>
      <div className="flex flex-col min-h-screen">
        {/* Header area */}
        <div className="px-2 sm:px-4 pt-2">
          {/* Wallet button - top right */}
          <div className="flex justify-end mb-2">
            <ConnectButton onOpenModal={() => setWalletModalOpen(true)} />
          </div>

          {/* ASCII Header */}
          <Header />
        </div>

        {/* Navigation */}
        <Nav className="mt-2" />

        {/* Main content */}
        <main className="flex-1 px-2 sm:px-4 py-4 page-enter">
          {children}
        </main>

        {/* Footer */}
        <Footer />

        {/* Status Bar */}
        <StatusBar
          walletAddress={ordinalsAddress || undefined}
          walletType={type || undefined}
          blockHeight={blockHeight || undefined}
          network={config.marketplace.network.toUpperCase()}
          connected={connected}
          nostrConnected={nostrConnected}
          nostrRelayCount={nostrRelayCount}
          className="sticky bottom-0"
        />
      </div>

      {/* Global notifications */}
      <Toaster />

      {/* Wallet connection modal */}
      <WalletModal
        isOpen={walletModalOpen}
        onClose={() => setWalletModalOpen(false)}
      />
    </CRTScreen>
  );
}

export default function ClientLayout({ children }: { children: React.ReactNode }) {
  return (
    <WalletProvider>
      <MarketplaceProvider>
        <InnerLayout>{children}</InnerLayout>
      </MarketplaceProvider>
    </WalletProvider>
  );
}
