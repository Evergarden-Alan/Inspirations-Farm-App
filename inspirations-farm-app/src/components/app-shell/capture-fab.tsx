"use client";

import { Sprout } from "lucide-react";
import { useTextCapture } from "@/features/capture/use-text-capture";

/**
 * Mobile/compact trigger for the shared capture sheet. The sheet itself lives
 * once in WorkspaceShell; this button only opens it and records focus return.
 */
export function DeskCaptureButton() {
  const { open, openSheet } = useTextCapture();
  return (
    <button
      type="button"
      onClick={(event) => openSheet(event.currentTarget)}
      aria-label="记一笔"
      aria-haspopup="dialog"
      aria-expanded={open}
      disabled={open}
      className="farm-header-capture inline-flex min-h-11 min-w-11 touch-manipulation items-center justify-center gap-1.5 rounded-xl bg-[var(--farm-green)] px-3 text-xs font-semibold text-[var(--primary-foreground)] transition-opacity hover:opacity-90 disabled:opacity-50 "
    >
      <Sprout className="size-4 sm:size-3.5" aria-hidden="true" />
      <span className="farm-header-capture-label hidden sm:inline">记一笔</span>
    </button>
  );
}
