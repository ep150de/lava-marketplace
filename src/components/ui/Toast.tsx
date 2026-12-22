"use client";

import React, { useEffect, useState } from "react";

export type ToastTone = "default" | "success" | "error";

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

/** Fire a toast from anywhere (no context plumbing needed). */
export function toast(message: string, tone: ToastTone = "default"): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("lava:toast", { detail: { message, tone } }));
}

const tones: Record<ToastTone, string> = {
  default: "border-crt text-crt",
  success: "border-green-500 text-green-500",
  error: "border-crt-error text-crt-error",
};

const marks: Record<ToastTone, string> = {
  default: "[*]",
  success: "[ok]",
  error: "[!]",
};

let nextId = 1;

/** Renders queued toasts. Mount once in the app shell. */
export function Toaster() {
  const [items, setItems] = useState<ToastItem[]>([]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ message: string; tone: ToastTone }>).detail;
      if (!detail?.message) return;
      const id = nextId++;
      setItems((prev) => [...prev.slice(-3), { id, message: detail.message, tone: detail.tone }]);
      setTimeout(() => {
        setItems((prev) => prev.filter((item) => item.id !== id));
      }, 5000);
    };
    window.addEventListener("lava:toast", handler);
    return () => window.removeEventListener("lava:toast", handler);
  }, []);

  if (items.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-14 right-3 z-[70] flex flex-col gap-2 font-mono text-xs max-w-xs"
    >
      {items.map((item) => (
        <div
          key={item.id}
          className={`border bg-crt-bg px-3 py-2 shadow-crt ${tones[item.tone]}`}
        >
          <span className="mr-1">{marks[item.tone]}</span>
          {item.message}
        </div>
      ))}
    </div>
  );
}
