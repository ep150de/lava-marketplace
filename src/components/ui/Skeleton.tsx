import React from "react";

interface SkeletonProps {
  className?: string;
}

/** Loading placeholder that keeps layout stable while data arrives. */
export default function Skeleton({ className = "h-4 w-full" }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={`animate-pulse border border-crt-border/40 bg-crt-bg-light/60 ${className}`}
    />
  );
}
