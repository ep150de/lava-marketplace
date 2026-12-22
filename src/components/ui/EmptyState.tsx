import React from "react";

interface EmptyStateProps {
  title: string;
  hint?: string;
  action?: React.ReactNode;
  className?: string;
}

export default function EmptyState({ title, hint, action, className = "" }: EmptyStateProps) {
  return (
    <div className={`border border-crt-border/50 border-dashed p-6 text-center font-mono ${className}`}>
      <div className="text-crt-dim text-sm">{title}</div>
      {hint && <div className="text-crt-dim text-[10px] mt-2 max-w-md mx-auto leading-relaxed">{hint}</div>}
      {action && <div className="mt-3 flex items-center justify-center gap-2">{action}</div>}
    </div>
  );
}
