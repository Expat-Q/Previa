"use client";

import React from "react";
import { motion } from "framer-motion";
import { AlertTriangle, Check, Loader2, ShieldAlert } from "lucide-react";

export type StepperStageState = "idle" | "running" | "pass" | "fail" | "hold";

export interface GateStepperStage {
  num: string;
  label: string;
  state: StepperStageState;
}

function stageTone(state: StepperStageState): {
  circle: string;
  text: string;
  line: string;
} {
  switch (state) {
    case "pass":
      return {
        circle: "bg-[var(--ok)] text-white border-[var(--ok)]",
        text: "text-[var(--ink)] font-semibold",
        line: "bg-[var(--ok)]",
      };
    case "fail":
      return {
        circle: "bg-[var(--reject)] text-white border-[var(--reject)]",
        text: "text-[var(--reject)] font-semibold",
        line: "bg-[var(--reject)]",
      };
    case "hold":
      return {
        circle: "bg-[var(--review)] text-white border-[var(--review)]",
        text: "text-[var(--review)] font-semibold",
        line: "bg-[var(--review)]",
      };
    case "running":
      return {
        circle:
          "bg-[var(--ink)] text-white border-[var(--ink)] ring-4 ring-black/10",
        text: "text-[var(--ink)] font-semibold",
        line: "bg-[var(--rule)]",
      };
    default:
      return {
        circle: "bg-white text-[var(--ink-faint)] border-[var(--rule)]",
        text: "text-[var(--ink-faint)]",
        line: "bg-[var(--rule)]",
      };
  }
}

export function GateStepper({ stages }: { stages: GateStepperStage[] }) {
  return (
    <div
      aria-label="5-stage verification progress"
      className="rounded-2xl border border-[var(--rule)] bg-white px-4 py-4 shadow-[0_1px_2px_rgba(20,20,18,0.03)] sm:px-6"
    >
      <div className="grid grid-cols-5 items-center gap-1 sm:gap-2">
        {stages.map((stage, idx) => {
          const tone = stageTone(stage.state);
          const isLast = idx === stages.length - 1;
          return (
            <div key={stage.num} className="relative flex flex-col items-center">
              {!isLast && (
                <div
                  aria-hidden="true"
                  className="absolute left-1/2 top-4 h-[2px] w-full -translate-y-1/2 bg-[var(--rule-soft)]"
                >
                  <motion.div
                    initial={{ scaleX: 0 }}
                    animate={{
                      scaleX:
                        stage.state === "pass" ||
                        stage.state === "fail" ||
                        stage.state === "hold"
                          ? 1
                          : 0,
                    }}
                    transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
                    className={`h-full w-full origin-left ${tone.line}`}
                  />
                </div>
              )}

              <motion.div
                initial={false}
                animate={{ scale: stage.state === "running" ? 1.06 : 1 }}
                transition={{ duration: 0.2 }}
                className={`relative z-10 flex h-8 w-8 items-center justify-center rounded-full border text-xs font-semibold transition-colors ${tone.circle}`}
              >
                {stage.state === "running" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : stage.state === "pass" ? (
                  <Check className="h-3.5 w-3.5" />
                ) : stage.state === "fail" ? (
                  <ShieldAlert className="h-3.5 w-3.5" />
                ) : stage.state === "hold" ? (
                  <AlertTriangle className="h-3.5 w-3.5" />
                ) : (
                  <span className="font-mono text-[11px]">{stage.num}</span>
                )}
              </motion.div>

              <span
                className={`mt-2 hidden truncate text-center text-[11px] sm:block ${tone.text}`}
              >
                {stage.label}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
