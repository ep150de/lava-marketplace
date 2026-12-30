"use client";

import React from "react";
import ThemeSwitcher from "@/components/ui/ThemeSwitcher";
import config from "../../../marketplace.config";

/**
 * Lava Terminal banner.
 *
 * Replaces the large ASCII logo with a compact responsive SVG lamp mark and
 * wordmark. The SVG blobs animate via CSS and stop under reduced motion.
 */
export default function Banner({ className = "" }: { className?: string }) {
  return (
    <div className={`font-mono ${className}`}>
      <div className="flex items-center justify-center gap-3 py-2">
        {/* Lava lamp mark */}
        <svg
          aria-hidden="true"
          viewBox="0 0 64 112"
          className="w-8 h-14 sm:w-11 sm:h-19 shrink-0 overflow-visible"
        >
          <defs>
            <clipPath id="lava-banner-glass">
              <path d="M18 8 C8 24, 8 52, 14 70 C18 82, 46 82, 50 70 C56 52, 56 24, 46 8 Z" />
            </clipPath>
            <radialGradient id="lava-banner-glass-bg" cx="50%" cy="40%" r="70%">
              <stop offset="0%" stopColor="var(--crt)" stopOpacity="0.28" />
              <stop offset="55%" stopColor="var(--crt)" stopOpacity="0.08" />
              <stop offset="100%" stopColor="var(--crt)" stopOpacity="0.02" />
            </radialGradient>
          </defs>

          {/* glass */}
          <path
            d="M18 8 C8 24, 8 52, 14 70 C18 82, 46 82, 50 70 C56 52, 56 24, 46 8 Z"
            fill="url(#lava-banner-glass-bg)"
            stroke="var(--crt)"
            strokeWidth="2"
          />

          {/* blobs */}
          <g clipPath="url(#lava-banner-glass)">
            <circle className="lava-banner-blob lava-banner-blob--a" cx="28" cy="56" r="7" fill="var(--crt)" />
            <circle className="lava-banner-blob lava-banner-blob--b" cx="38" cy="46" r="5" fill="var(--crt-bright)" />
            <circle className="lava-banner-blob lava-banner-blob--c" cx="30" cy="38" r="4" fill="var(--crt)" />
            <ellipse className="lava-banner-pool" cx="32" cy="74" rx="20" ry="7" fill="var(--crt)" opacity="0.7" />
          </g>

          {/* cap + base */}
          <rect x="24" y="3" width="16" height="5" fill="var(--crt)" opacity="0.9" />
          <path d="M18 86 L46 86 L52 104 Q32 112 12 104 Z" fill="var(--crt)" opacity="0.85" />
          <rect x="16" y="102" width="32" height="5" fill="var(--crt)" opacity="0.6" />
          <ellipse cx="32" cy="109" rx="22" ry="2.5" fill="var(--crt)" opacity="0.25" />
        </svg>

        {/* Wordmark + facts */}
        <div className="text-left min-w-0">
          <div className="text-crt-bright text-xl sm:text-2xl md:text-3xl font-bold tracking-[0.18em] ascii-glow text-glow leading-none">
            LAVA TERMINAL
          </div>
          <div className="text-crt text-[9px] sm:text-[11px] tracking-[0.18em] mt-1.5">
            BITCOIN LAVA LAMPS: WALL OF ENTROPY
          </div>
          <div className="text-crt-dim text-[8px] sm:text-[10px] tracking-[0.12em] mt-0.5">
            {config.collection.totalSupply.toLocaleString()} INSCRIPTIONS
            <span className="mx-1.5" aria-hidden="true">|</span>
            22 COLORS + 1 MYSTERY
            <span className="mx-1.5" aria-hidden="true">|</span>
            est. 2023
          </div>
        </div>
      </div>

      {/* Version / build / theme */}
      <div className="flex items-center justify-center gap-3 flex-wrap text-crt-dim text-[10px] md:text-xs">
        <span>
          {config.marketplace.name} v1.2
          <span className="mx-1" aria-hidden="true">|</span>
          BUILD {process.env.NEXT_PUBLIC_BUILD_HASH ?? "dev"}
          <span className="mx-1" aria-hidden="true">|</span>
          by {config.collection.artist}
          <span className="mx-1" aria-hidden="true">|</span>
          OPEN SOURCE
        </span>
        <ThemeSwitcher />
      </div>
    </div>
  );
}
