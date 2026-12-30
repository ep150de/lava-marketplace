"use client";

import React from "react";
import Banner from "./Banner";

interface HeaderProps {
  className?: string;
  compact?: boolean;
}

/**
 * Site header. Delegates to the responsive Banner (SVG lamp mark + wordmark +
 * build hash + theme switcher).
 */
export default function Header({ className = "" }: HeaderProps) {
  return (
    <header className={className} aria-label="Lava Terminal">
      <Banner />
    </header>
  );
}
