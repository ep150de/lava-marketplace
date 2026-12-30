"use client";

import React, { useEffect, useRef, useState } from "react";
import { useTheme } from "@/hooks/useTheme";
import { THEMES } from "@/lib/theme/themes";

interface ThemeSwitcherProps {
  className?: string;
}

/** Compact theme picker for the CRT color schemes. */
export default function ThemeSwitcher({ className = "" }: ThemeSwitcherProps) {
  const { theme, setTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const current = THEMES.find((t) => t.key === theme) ?? THEMES[0];

  return (
    <div ref={rootRef} className={`relative inline-block font-mono ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Color theme: ${current.label}`}
        className="flex items-center gap-1.5 border border-crt-border px-1.5 py-0.5 text-[10px] text-crt-dim hover:border-crt hover:text-crt cursor-pointer"
      >
        <span
          aria-hidden="true"
          className="inline-block w-2.5 h-2.5 border"
          style={{ backgroundColor: current.swatch, borderColor: current.swatch }}
        />
        THEME: {current.label}
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Color themes"
          className="absolute right-0 mt-1 z-50 min-w-36 border border-crt-border bg-crt-bg p-1 shadow-crt"
        >
          {THEMES.map((t) => (
            <button
              key={t.key}
              type="button"
              role="menuitemradio"
              aria-checked={t.key === theme}
              onClick={() => {
                setTheme(t.key);
                setOpen(false);
              }}
              className={`w-full flex items-center gap-2 px-1.5 py-1 text-[10px] text-left cursor-pointer ${
                t.key === theme
                  ? "bg-crt text-crt-bg"
                  : "text-crt-dim hover:text-crt hover:bg-crt/10"
              }`}
            >
              <span
                aria-hidden="true"
                className="inline-block w-2.5 h-2.5 border border-crt-border"
                style={{ backgroundColor: t.swatch }}
              />
              {t.label}
              {t.key === theme && <span className="ml-auto">[*]</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
