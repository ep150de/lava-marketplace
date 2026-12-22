import React from "react";

interface StatProps {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  tone?: "default" | "bright" | "ok" | "danger" | "dim";
  className?: string;
}

const valueTones = {
  default: "text-crt",
  bright: "text-crt-bright",
  ok: "text-green-500",
  danger: "text-crt-error",
  dim: "text-crt-dim",
};

export function Stat({ label, value, hint, tone = "bright", className = "" }: StatProps) {
  return (
    <div className={`border border-crt-border p-2 font-mono ${className}`}>
      <div className="text-crt-dim text-[10px] uppercase tracking-wider">{label}</div>
      <div className={`text-sm ${valueTones[tone]}`}>{value}</div>
      {hint && <div className="text-crt-dim text-[10px] mt-0.5">{hint}</div>}
    </div>
  );
}

export function StatBar({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`grid grid-cols-2 md:grid-cols-4 gap-2 font-mono ${className}`}>{children}</div>;
}
