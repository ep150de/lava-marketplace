import React from "react";

type PanelTone = "default" | "danger" | "success" | "warning";

interface PanelProps {
  title?: React.ReactNode;
  right?: React.ReactNode;
  tone?: PanelTone;
  children: React.ReactNode;
  className?: string;
}

const toneClasses: Record<PanelTone, string> = {
  default: "border-crt-border",
  danger: "border-crt-error",
  success: "border-green-500",
  warning: "border-crt",
};

export default function Panel({
  title,
  right,
  tone = "default",
  children,
  className = "",
}: PanelProps) {
  return (
    <section className={`border ${toneClasses[tone]} p-3 font-mono text-xs ${className}`}>
      {(title || right) && (
        <div className="flex items-center justify-between gap-2 mb-2">
          {title && <div className="text-crt-dim uppercase tracking-wider">{title}</div>}
          {right && <div className="flex items-center gap-2">{right}</div>}
        </div>
      )}
      {children}
    </section>
  );
}
