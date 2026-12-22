"use client";

import React, { useState } from "react";

interface CopyButtonProps {
  value: string;
  label?: string;
  className?: string;
}

export default function CopyButton({ value, label = "COPY", className = "" }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable (insecure context): leave the value visible.
    }
  };

  return (
    <button
      type="button"
      onClick={copy}
      aria-label={`Copy ${value}`}
      className={`border border-crt-border px-1.5 py-0.5 text-[10px] text-crt-dim hover:border-crt hover:text-crt cursor-pointer ${className}`}
    >
      [{copied ? "COPIED" : label}]
    </button>
  );
}
