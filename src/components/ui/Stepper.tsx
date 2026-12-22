import React from "react";

export interface Step {
  key: string;
  label: string;
}

interface StepperProps {
  steps: Step[];
  current: number;
  className?: string;
}

/** Terminal-style progress stepper. Marks completed, active and pending steps. */
export default function Stepper({ steps, current, className = "" }: StepperProps) {
  return (
    <ol
      className={`flex items-center gap-1 overflow-x-auto font-mono text-[10px] uppercase tracking-wider ${className}`}
      aria-label="Progress"
    >
      {steps.map((step, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <React.Fragment key={step.key}>
            {i > 0 && <li aria-hidden="true" className="text-crt-border px-0.5">/</li>}
            <li
              aria-current={active ? "step" : undefined}
              className={`whitespace-nowrap px-1.5 py-0.5 border ${
                done
                  ? "border-crt-dim text-crt-dim"
                  : active
                    ? "border-crt text-crt-bright text-glow"
                    : "border-crt-border/40 text-crt-border"
              }`}
            >
              {done ? "[x]" : active ? "[>]" : "[ ]"} {step.label}
            </li>
          </React.Fragment>
        );
      })}
    </ol>
  );
}
