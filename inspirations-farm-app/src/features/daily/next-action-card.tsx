"use client";

import { Play, Shuffle, Clock3, RefreshCw, AlertTriangle } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type NextActionState =
  | { kind: "stale-day"; title: string; reason: string; currentDate: string }
  | { kind: "appointment"; title: string; reason: string }
  | { kind: "overlap"; title: string; reason: string }
  | { kind: "focus"; title: string; reason: string; actionLabel?: string }
  | { kind: "candidate"; title: string; reason: string; canSwap: boolean }
  | { kind: "empty"; title: string; reason: string }
  | { kind: "error"; title: string; reason: string; canRetry: boolean; previousDate?: string | null }
  | { kind: "unsafe"; title: string; reason: string };

interface NextActionCardProps {
  state: NextActionState;
  disabled?: boolean;
  onStartFocus?: () => void;
  onSwap?: () => void;
  onSnooze?: () => void;
  onRetry?: () => void;
  onPreviousDay?: () => void;
  onFocusLocate?: () => void;
  onSwitchDay?: () => void;
}

/**
 * D visual hero: a single, deterministic next action. It never invents an
 * action, never shows a fake timeline, and only renders buttons whose
 * behavior exists in A1a.
 */
export function NextActionCard({
  state,
  disabled = false,
  onStartFocus,
  onSwap,
  onSnooze,
  onRetry,
  onPreviousDay,
  onFocusLocate,
  onSwitchDay,
}: NextActionCardProps) {
  return (
    <Card className="farm-next-action" data-next-action-kind={state.kind}>
      <div className="farm-next-action-scene" aria-hidden="true">
        <svg viewBox="0 0 340 266" preserveAspectRatio="xMaxYMax slice">
          <defs>
            <pattern id="farm-lines" patternUnits="userSpaceOnUse" width="6" height="6" patternTransform="rotate(53)">
              <path d="M0 0V6" stroke="#f7efcb" strokeWidth="1.5" />
            </pattern>
            <g id="farm-tree">
              <path d="M0 0v-56" stroke="#345448" strokeWidth="3" />
              <path d="M0 -9Q-22 -20 0 -77Q24 -22 0 -9" fill="#32654d" />
              <path d="M0 -10V-59M0 -19l-6 -10M0 -32l6 -9" stroke="#a0b48b" fill="none" />
            </g>
          </defs>
          <circle cx="245" cy="74" r="35" fill="#f6bd72" />
          <path d="M84 122Q126 71 182 107T340 91V270H0Z" fill="#abc6ae" />
          <path d="M0 175Q57 153 119 145T231 126T340 122V266H0" fill="#81aa8d" />
          <path d="M35 206Q122 153 226 151T345 114V267H0Z" fill="#d7cf8b" />
          <path d="M35 206Q122 153 226 151T345 114V267H0Z" fill="url(#farm-lines)" />
          <path d="M122 267Q142 198 219 182T340 169V267" fill="#70996a" />
          <path d="M210 267Q222 213 345 193V267" fill="#477a5f" />
          <g stroke="#2a594a" strokeWidth="1.8" fill="none">
            <path d="M160 60q6 -5 11 1q2 -8 10 -8m-5 19q4 -4 8 0q2 -5 7 -5" />
          </g>
          <use href="#farm-tree" transform="translate(288 158) scale(.77)" />
          <use href="#farm-tree" transform="translate(307 156) scale(1.12)" />
          <path d="M171 170v-31l20 -16l18 16v28" fill="#fbf0cf" />
          <path d="M208 139l43 -3v29l-43 2" fill="#e2c395" />
          <path d="M165 144l25 -25l46 1l23 20h-51l-18 -15l-20 19" fill="#a35537" />
          <path d="M186 169v-18h10v18m23 -23h8v8h-8zm14 0h8v8h-8z" fill="#4b5646" />
          <use href="#farm-tree" transform="translate(148 174) scale(.62)" />
          <path d="M99 266Q240 201 173 192T189 169Q131 184 155 194T59 266" fill="#f8e6b4" />
          <path d="M135 268Q219 241 260 210T345 204V267" fill="#356850" />
          <path d="M204 270Q246 234 351 219" fill="none" stroke="#b3c387" strokeWidth="2" />
        </svg>
      </div>

      <CardContent className="farm-next-action-body">
        <div className="farm-next-action-eyebrow">
          <span aria-hidden="true" className="farm-next-action-rule" />
          {state.kind === "stale-day"
            ? "已进入新的一天"
            : state.kind === "appointment"
              ? "接下来"
              : state.kind === "overlap"
                ? "时间有重叠"
                : state.kind === "focus"
            ? "正在专注"
            : state.kind === "candidate"
              ? "现在可以做"
              : state.kind === "empty"
                ? "自由时间"
                : state.kind === "error"
                  ? "暂时不可用"
                  : "需要核对"}
        </div>
        <h2 className="farm-next-action-title">{state.title}</h2>
        <p className="farm-next-action-reason">{state.reason}</p>

        <div className="farm-next-action-tools">
          {state.kind === "stale-day" && (
            <Button
              type="button"
              className="farm-primary-button h-11 px-4"
              onClick={onSwitchDay}
              disabled={disabled}
            >
              切换到 {state.currentDate}
            </Button>
          )}
          {state.kind === "focus" && (
            <Button
              type="button"
              className="farm-primary-button h-11 px-4"
              onClick={onFocusLocate}
              disabled={disabled}
            >
              <Clock3 className="size-4" aria-hidden="true" />
              {state.actionLabel ?? "回到专注"}
            </Button>
          )}
          {state.kind === "candidate" && (
            <>
              <Button
                type="button"
                className="farm-primary-button h-11 px-4"
                onClick={onStartFocus}
                disabled={disabled}
              >
                <Play className="size-4" aria-hidden="true" />
                开始专注
              </Button>
              {state.canSwap && (
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 px-3"
                  onClick={onSwap}
                  disabled={disabled}
                >
                  <Shuffle className="size-4" aria-hidden="true" />
                  换一个
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                className="h-11 px-3"
                onClick={onSnooze}
                disabled={disabled}
              >
                稍后
              </Button>
            </>
          )}
          {state.kind === "error" && state.canRetry && (
            <>
              <Button
                type="button"
                className="farm-primary-button h-11 px-4"
                onClick={onRetry}
                disabled={disabled}
              >
                <RefreshCw className="size-4" aria-hidden="true" />
                重试
              </Button>
              {state.previousDate && (
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 px-4"
                  onClick={onPreviousDay}
                  disabled={disabled}
                >
                  返回 {state.previousDate}
                </Button>
              )}
            </>
          )}
          {state.kind === "unsafe" && (
            <span className="flex items-center gap-1.5 text-xs text-[var(--farm-warning)]">
              <AlertTriangle className="size-3.5" aria-hidden="true" />
              请在 Obsidian 核对原文结构
            </span>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export function nextActionClassName(state: NextActionState): string {
  return cn("farm-next-action", `farm-next-action--${state.kind}`);
}
