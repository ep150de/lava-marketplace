import React from "react";

interface PageHeaderProps {
  title: string;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  breadcrumb?: React.ReactNode;
  className?: string;
}

export default function PageHeader({
  title,
  subtitle,
  actions,
  breadcrumb,
  className = "",
}: PageHeaderProps) {
  return (
    <div className={`border-b border-crt-dim pb-2 font-mono ${className}`}>
      {breadcrumb && <div className="text-crt-dim text-[10px] mb-1">{breadcrumb}</div>}
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-crt-bright text-sm tracking-wider">{title}</h1>
          {subtitle && <p className="text-crt-dim text-xs mt-1">{subtitle}</p>}
        </div>
        {actions && <div className="flex items-center gap-2 flex-wrap">{actions}</div>}
      </div>
    </div>
  );
}
