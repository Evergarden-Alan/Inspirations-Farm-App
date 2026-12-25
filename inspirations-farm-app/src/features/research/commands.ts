import { createOperationId } from "@/lib/operation-id";
import type { ResearchCommand, ResearchReceipt } from "@/lib/research-contract";

export type SendResult = { ok: boolean; receipt?: ResearchReceipt; code?: string; pending?: boolean };

export interface PendingOperation {
  operationId: string;
  command: ResearchCommand;
  phase: "sending" | "pending";
  draft?: string;
}

export function newOperationId(): string {
  return createOperationId();
}

export function pauseCheckpoint(wid: string, vid: string, step: number, text: string, locator: string, revision: number): ResearchCommand {
  return {
    operationId: newOperationId(),
    target: `work:${wid}`,
    expectedRevision: revision,
    action: "checkpoint",
    payload: { vid, stage: step, text, locator },
  };
}

export function stageCommand(wid: string, vid: string, step: number, revision: number): ResearchCommand {
  return {
    operationId: newOperationId(),
    target: `work:${wid}`,
    expectedRevision: revision,
    action: "setStage",
    payload: { vid, stage: step },
  };
}

export function flagsCommand(wid: string, saved: boolean, later: boolean, revision: number): ResearchCommand {
  return {
    operationId: newOperationId(),
    target: `work:${wid}`,
    expectedRevision: revision,
    action: "setFlags",
    payload: { saved, later },
  };
}

export function modeCommand(wid: string, mode: "deep" | "light" | null, revision: number): ResearchCommand {
  return {
    operationId: newOperationId(),
    target: `work:${wid}`,
    expectedRevision: revision,
    action: "setMode",
    payload: { mode },
  };
}

export function readingBooleanCommand(
  wid: string, action: "setLightDone" | "setOriginal" | "setFinished", vid: string, value: boolean, revision: number,
): ResearchCommand {
  return {
    operationId: newOperationId(),
    target: `work:${wid}`,
    expectedRevision: revision,
    action,
    payload: { vid, value },
  };
}

export function linkCommand(wid: string, vid: string, oid: string, linked: boolean, revision: number): ResearchCommand {
  return {
    operationId: newOperationId(),
    target: `work:${wid}`,
    expectedRevision: revision,
    action: "setLink",
    payload: { vid, oid, linked },
  };
}

export function createObjectCommand(oid: string, kind: "topic" | "question", label: string): ResearchCommand {
  return {
    operationId: newOperationId(),
    target: `object:${oid}`,
    expectedRevision: 0,
    action: "createObject",
    payload: { kind, label },
  };
}

export function renameObjectCommand(oid: string, label: string, revision: number): ResearchCommand {
  return {
    operationId: newOperationId(),
    target: `object:${oid}`,
    expectedRevision: revision,
    action: "renameObject",
    payload: { label },
  };
}

export function replacePreferencesCommand(config: unknown, revision: number): ResearchCommand {
  return {
    operationId: newOperationId(),
    target: "preferences",
    expectedRevision: revision,
    action: "replacePreferences",
    payload: { config: config as Record<string, unknown> },
  };
}

export interface SaveAndContinueResult {
  state: "saved" | "partial" | "failed" | "pending";
  savedNote: boolean;
  bookmarkMoved: boolean;
  verifyOperationId?: string;
  revision?: number;
}

export function planSaveAndContinue(input: {
  wid: string;
  vid: string;
  step: number;
  text: string;
  locator?: string;
  revision: number;
  send: (command: ResearchCommand) => SendResult;
}): SaveAndContinueResult {
  const first = pauseCheckpoint(input.wid, input.vid, input.step, input.text, input.locator ?? "", input.revision);
  const firstResult = input.send(first);
  if (!firstResult.ok) {
    return {
      state: firstResult.pending ? "pending" : "failed",
      savedNote: false, bookmarkMoved: false,
      verifyOperationId: first.operationId,
    };
  }
  const nextStep = Math.min(6, input.step + 1);
  const second = stageCommand(input.wid, input.vid, nextStep, firstResult.receipt!.revision);
  const secondResult = input.send(second);
  if (!secondResult.ok) {
    return {
      state: secondResult.pending ? "pending" : "partial",
      savedNote: true, bookmarkMoved: false,
      verifyOperationId: second.operationId,
      revision: firstResult.receipt!.revision,
    };
  }
  return {
    state: "saved", savedNote: true, bookmarkMoved: true,
    revision: secondResult.receipt!.revision,
  };
}

export function validatePreferencesDraft(draft: {
  interests: Array<{ id: string; label: string; terms: string[]; priority: 1 | 2 | 3; mode: "deep" | "light"; paused: boolean }>;
  mix: Array<number | string>;
  limit: number;
}): { ok: true; config: { interests: typeof draft.interests; mix: [number, number, number]; limit: number } } | { ok: false; error: string } {
  if (draft.interests.some((i) => !i.label.trim())) return { ok: false, error: "请填写方向或问题名称" };
  const labels = new Set(draft.interests.map((i) => i.label.normalize("NFKC").trim().toLowerCase()));
  if (labels.size !== draft.interests.length) return { ok: false, error: "方向或问题名称不能重复" };
  const mix = draft.mix.map((v) => (typeof v === "string" ? Number(v) : v));
  if (mix.length !== 3 || mix.some((v) => !Number.isInteger(v) || v < 0 || v > 100) || mix.reduce((a, b) => a + b, 0) !== 100) {
    return { ok: false, error: "比例须为非负整数且合计 100" };
  }
  if (!Number.isInteger(draft.limit) || draft.limit < 1 || draft.limit > 30) {
    return { ok: false, error: "每期条数须在 1–30 之间" };
  }
  return { ok: true, config: { interests: draft.interests, mix: mix as [number, number, number], limit: draft.limit } };
}
