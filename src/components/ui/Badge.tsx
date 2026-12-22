import React from "react";

export type BadgeTone = "default" | "dim" | "bright" | "ok" | "warn" | "danger";

interface BadgeProps {
  tone?: BadgeTone;
  children: React.ReactNode;
  className?: string;
  title?: string;
}

const tones: Record<BadgeTone, string> = {
  default: "border-crt text-crt",
  dim: "border-crt-dim text-crt-dim",
  bright: "border-crt-bright text-crt-bright",
  ok: "border-green-500 text-green-500",
  warn: "border-crt text-crt",
  danger: "border-crt-error text-crt-error",
};

export default function Badge({ tone = "default", children, className = "", title }: BadgeProps) {
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 border px-1.5 py-0.5 text-[10px] uppercase tracking-wider whitespace-nowrap ${tones[tone]} ${className}`}
    >
      {children}
    </span>
  );
}
