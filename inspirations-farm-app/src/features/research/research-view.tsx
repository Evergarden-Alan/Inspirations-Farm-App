"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/components/app-shell/toast";
import {
  postResearchCommand,
  readResearchObjects,
  readResearchPreferences,
} from "@/lib/research-client";
import type {
  ResearchCommand,
  ResearchObject,
  ResearchObjects,
  ResearchPreferences,
  ResearchReceipt,
} from "@/lib/research-contract";
import { BriefList } from "./brief-list";
import { WorkDetail } from "./work-detail";
import { PreferencesEditor } from "./preferences";
import { ObjectLinkDialog } from "./object-links";
import { ReadingPreviewDialog } from "./reading-preview";
import { previewReading } from "./preview";
import {
  EMPTY_RESEARCH_QUERY,
  parseResearchQuery,
  type ResearchQuery,
} from "./query";
import { useResearchDetail, useResearchList } from "./use-research";
import {
  canSubmitWithoutChoice,
  chooseLocalDraft,
  draftKey,
  mayFinish,
  type DraftMap,
} from "./reading-model";
import { initialStep, shouldAskBeforeSwitch } from "./study-actions";
import {
  createObjectCommand,
  flagsCommand,
  linkCommand,
  modeCommand,
  newOperationId,
  pauseCheckpoint,
  readingBooleanCommand,
  replacePreferencesCommand,
  stageCommand,
} from "./commands";
import { useResearchPendingRegistry } from "./research-provider";
import { useResearchDraftStore, useResearchDrafts } from "./draft-provider";
import { RESEARCH_PENDING_EVENT, RESEARCH_REPLAY_REJECTED_EVENT } from "./pending-events";
import { classifyCommandResult, takeResolvedRefresh } from "./pending";

function sameOriginRequest(url: string, init?: RequestInit) {
  return fetch(url, { ...init, credentials: "same-origin" });
}

function formatFailureOutcome(outcome: { definite: boolean; code: string; status?: number }) {
  return outcome.definite
    ? { status: outcome.status ?? (outcome.code === "TOO_LARGE" ? 413 : outcome.code === "INVALID_INPUT" ? 400 : 409), code: outcome.code }
    : { status: 503, code: "RESEARCH_UNAVAILABLE" };
}

type SendOutcome =
  | { ok: true; receipt: ResearchReceipt }
  | { ok: false; definite: false; code: "PENDING" }
  | { ok: false; definite: true; code: string; status?: number };

async function sendCommand(command: ResearchCommand): Promise<SendOutcome> {
  try {
    const result = await postResearchCommand("/api/research/commands", command, {
      request: sameOriginRequest,
      signal: new AbortController().signal,
      budgetMs: 3000,
    });
    if (result.status === 200 && result.receipt) return { ok: true, receipt: result.receipt };
    const code = result.code ?? "CONFLICT";
    // Explicit server rejections (4xx or write-disabled) are definite: nothing committed.
    const definite = result.status >= 400 && result.status < 500
      || (result.status === 503 && (code === "RESEARCH_WRITE_DISABLED" || code === "RESEARCH_DISABLED"));
    if (definite) return { ok: false, definite: true, code, status: result.status };
    return { ok: false, definite: false, code: "PENDING" };
  } catch {
    return { ok: false, definite: false, code: "PENDING" };
  }
}

type CommandOutcome = "ok" | "pending" | "rejected" | "conflict" | "skipped" | "conflict_operation";

type ConflictInfo = {
  target: string;
  operationId: string;
  localText: string;
  submittedRevision: number;
  wid: string | null;
  vid: string | null;
  step: number | null;
};

export function ResearchView({
  researchEnabled,
  writeEnabled,
}: {
  researchEnabled: boolean;
  writeEnabled: boolean;
}) {
  const [query, setQuery] = useState<ResearchQuery>(EMPTY_RESEARCH_QUERY);
  const [detailSnapshot, setDetailSnapshot] = useState<string | null>(null);
  const [screen, setScreen] = useState<"list" | "preferences">("list");
  const [preferences, setPreferences] = useState<ResearchPreferences | null>(null);
  const [preferenceError, setPreferenceError] = useState<string | null>(null);
  const [objects, setObjects] = useState<ResearchObjects | null>(null);
  const [objectsError, setObjectsError] = useState<string | null>(null);
  const [objectsLoading, setObjectsLoading] = useState(false);
  const [tempMode, setTempMode] = useState<{ wid: string; vid: string; mode: "deep" | "light" } | null>(null);
  const [conflict, setConflict] = useState<ConflictInfo | null>(null);
  const [linkedPickOpen, setLinkedPickOpen] = useState(false);
  const [savingLabel, setSavingLabel] = useState<string | null>(null);
  const [busyTarget, setBusyTarget] = useState<string | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const registry = useResearchPendingRegistry();
  const draftStore = useResearchDraftStore();
  const drafts: DraftMap = useResearchDrafts();
  const lastScrollRef = useRef(0);
  const triggerRef = useRef<HTMLElement | null>(null);
  const previousWidRef = useRef<string | null>(null);
  const awaitingSnapshotRef = useRef(false);
  const preferencesRequestRef = useRef(0);
  const objectsRequestRef = useRef(0);
  const viewStateRef = useRef<{ wid: string | null; vid: string | null; step: number | null }>({
    wid: null, vid: null, step: null,
  });

  const list = useResearchList(researchEnabled, query);
  const listReloadRef = useRef(list.reload);
  const listSnapshotRef = useRef<string | null>(null);
  useEffect(() => {
    listReloadRef.current = list.reload;
    listSnapshotRef.current = list.page?.snapshot ?? null;
  }, [list.reload, list.page?.snapshot]);
  const onSnapshotChanged = useCallback(() => {
    awaitingSnapshotRef.current = true;
    listReloadRef.current();
  }, []);
  const detailState = useResearchDetail(researchEnabled, query.wid, query.vid, detailSnapshot, onSnapshotChanged);
  const refreshDetail = useCallback((nextSnapshot?: string | null) => {
    detailState.refresh(nextSnapshot ?? listSnapshotRef.current);
  }, [detailState]);

  useEffect(() => {
    if (!awaitingSnapshotRef.current || !list.page?.snapshot) return;
    awaitingSnapshotRef.current = false;
    const nextSnapshot = list.page.snapshot;
    setDetailSnapshot(nextSnapshot);
    if (query.wid) detailState.refresh(nextSnapshot);
  }, [list.page?.snapshot, query.wid, detailState]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const timer = setTimeout(() => {
      setQuery(parseResearchQuery(new URL(window.location.href).searchParams));
    }, 0);
    const onPop = () => {
      setQuery(parseResearchQuery(new URL(window.location.href).searchParams));
    };
    window.addEventListener("popstate", onPop);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("popstate", onPop);
    };
  }, []);

  const loadPreferences = useCallback(async () => {
    if (!researchEnabled) return;
    const requestId = ++preferencesRequestRef.current;
    try {
      const result = await readResearchPreferences("/api/research/preferences", {
        request: sameOriginRequest,
        signal: new AbortController().signal,
        budgetMs: 2500,
      });
      if (requestId !== preferencesRequestRef.current) return;
      setPreferences(result);
      setPreferenceError(null);
    } catch {
      if (requestId !== preferencesRequestRef.current) return;
      setPreferenceError("暂时无法读取关注配置");
    }
  }, [researchEnabled]);

  const loadObjects = useCallback(async () => {
    if (!researchEnabled) return;
    const requestId = ++objectsRequestRef.current;
    setObjectsLoading(true);
    setObjectsError(null);
    try {
      const collected: ResearchObject[] = [];
      let cursor: string | null = null;
      for (let pageIndex = 0; pageIndex < 40; pageIndex++) {
        const url = cursor
          ? `/api/research/objects?cursor=${encodeURIComponent(cursor)}`
          : "/api/research/objects";
        const result = await readResearchObjects(url, {
          request: sameOriginRequest,
          signal: new AbortController().signal,
          budgetMs: 2500,
        });
        if (requestId !== objectsRequestRef.current) return;
        collected.push(...result.items);
        cursor = result.next;
        if (!cursor) break;
      }
      setObjects({ items: collected, next: null });
    } catch {
      if (requestId !== objectsRequestRef.current) return;
      setObjectsError("暂时无法读取主题或问题列表");
    } finally {
      if (requestId === objectsRequestRef.current) setObjectsLoading(false);
    }
  }, [researchEnabled]);

  useEffect(() => {
    if (!researchEnabled) return;
    if (screen === "preferences") {
      const timer = setTimeout(() => { void loadPreferences(); }, 0);
      return () => clearTimeout(timer);
    }
  }, [researchEnabled, screen, loadPreferences]);

  useEffect(() => {
    if (!researchEnabled) return;
    if (query.wid || linkedPickOpen || linkOpen) {
      const timer = setTimeout(() => { void loadObjects(); }, 0);
      return () => clearTimeout(timer);
    }
  }, [researchEnabled, query.wid, linkedPickOpen, linkOpen, loadObjects]);

  useEffect(() => {
    const applyResolved = (target: string, operationId: string) => {
      if (target === "preferences") void loadPreferences();
      else if (target.startsWith("object:")) void loadObjects();
      else {
        refreshDetail();
        list.reload();
      }
      registry.forget(operationId);
    };
    const onResolved = (event: Event) => {
      const { operationId, target } = (event as CustomEvent<{ operationId: string; target?: string }>).detail;
      const info = takeResolvedRefresh(registry, operationId);
      const resolvedTarget = target ?? info?.target;
      if (!resolvedTarget) return;
      applyResolved(resolvedTarget, operationId);
    };
    const onRejected = (event: Event) => {
      const detail = (event as CustomEvent<{
        operationId: string;
        target: string;
        command: ResearchCommand;
        code: string;
        kind: string;
        draft?: string;
      }>).detail;
      registry.forget(detail.operationId);
      if (detail.target === "preferences") {
        void loadPreferences();
        toast.info("原偏好修改已明确被拒绝，请重新比较后再保存");
        return;
      }
      if (detail.target.startsWith("object:")) {
        void loadObjects();
        return;
      }
      if (detail.target.startsWith("work:")) {
        const wid = detail.target.slice("work:".length);
        const { vid, stage } = detail.command.payload as { vid?: string; stage?: number };
        if (query.wid === wid && detail.draft !== undefined && vid) {
          const step = detail.command.action === "checkpoint" ? Number(stage ?? 0) : 0;
          if (step >= 1 && step <= 6) {
            draftStore.reconcileWithRemote(wid, vid, step, "", detail.command.expectedRevision);
          }
          if (detail.code === "REVISION_CONFLICT") {
            setConflict({
              target: detail.target,
              operationId: detail.operationId,
              localText: detail.draft,
              submittedRevision: detail.command.expectedRevision,
              wid,
              vid,
              step: step >= 1 && step <= 6 ? step : null,
            });
          }
        }
        setDetailSnapshot(listSnapshotRef.current);
        refreshDetail();
        list.reload();
      }
    };
    window.addEventListener(RESEARCH_PENDING_EVENT, onResolved);
    window.addEventListener(RESEARCH_REPLAY_REJECTED_EVENT, onRejected);
    return () => {
      window.removeEventListener(RESEARCH_PENDING_EVENT, onResolved);
      window.removeEventListener(RESEARCH_REPLAY_REJECTED_EVENT, onRejected);
    };
  }, [detailState, list, registry, loadPreferences, loadObjects, refreshDetail, query.wid, draftStore]);


  function updateQuery(patch: Partial<ResearchQuery>, opts: { push?: boolean } = {}) {
    setQuery((current) => {
      const next = { ...current, ...patch };
      if (next.view !== "linked") next.oid = null;
      if (typeof window !== "undefined") {
        const url = new URL(window.location.href);
        const params = new URLSearchParams();
        params.set("section", "research");
        if (next.view !== "brief") params.set("view", next.view);
        if (next.view === "linked" && next.oid) params.set("oid", next.oid);
        if (next.wid) params.set("wid", next.wid);
        if (next.vid) params.set("vid", next.vid);
        if (next.iid) params.set("iid", next.iid);
        if (next.mode) params.set("mode", next.mode);
        url.search = params.toString();
        if (opts.push) window.history.pushState(null, "", url.toString());
        else window.history.replaceState(null, "", url.toString());
      }
      return next;
    });
  }

  const detail = detailState.detail;

  function currentDraft() {
    if (!detail) return { step: 1, text: "", dirty: false, stale: false };
    const wid = detail.work.wid;
    const vid = detail.current.vid;
    const marker = drafts[draftKey(wid, vid, 0)];
    const step = marker?.step ?? initialStep(detail);
    const entry = drafts[draftKey(wid, vid, step)];
    return {
      step,
      text: entry?.text ?? detail.reading.notes[step - 1]?.text ?? "",
      dirty: entry?.dirty ?? false,
      stale: entry?.stale ?? false,
    };
  }

  function setDraftFor(step: number, text: string) {
    if (!detail) return;
    const savedText = detail.reading.notes[step - 1]?.text ?? "";
    draftStore.put(
      detail.work.wid, detail.current.vid, step, text, savedText, detail.library.revision,
    );
  }

  function chooseStep(step: number) {
    if (!detail) return;
    const wid = detail.work.wid;
    const vid = detail.current.vid;
    const markerKey = draftKey(wid, vid, 0);
    draftStore.replace({
      ...draftStore.snapshot(),
      [markerKey]: { step, text: "", dirty: false, originalText: "", baseRevision: detail.library.revision },
    });
    updateQuery({ wid, vid, iid: detail.card?.iid ?? null, mode: query.mode });
  }

  function openWork(item: { wid: string; vid: string }) {
    lastScrollRef.current = typeof window !== "undefined" ? window.scrollY : 0;
    triggerRef.current = typeof document !== "undefined" && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const iid = query.view === "brief" ? list.page?.issue?.iid ?? null : null;
    setDetailSnapshot(list.page?.snapshot ?? null);
    setConflict(null);
    setTempMode(null);
    updateQuery({ wid: item.wid, vid: item.vid, iid, mode: null }, { push: true });
  }

  function backToList() {
    updateQuery({ wid: null, vid: null, iid: null, mode: null });
    restoreListPosition();
  }

  function restoreListPosition() {
    if (typeof window === "undefined") return;
    requestAnimationFrame(() => {
      window.scrollTo({ top: lastScrollRef.current });
      const trigger = triggerRef.current;
      if (trigger && trigger.isConnected) trigger.focus({ preventScroll: true });
      triggerRef.current = null;
    });
  }

  useEffect(() => {
    const previous = previousWidRef.current;
    previousWidRef.current = query.wid;
    if (!previous || query.wid) return;
    requestAnimationFrame(() => {
      window.scrollTo({ top: lastScrollRef.current });
      const trigger = triggerRef.current;
      if (trigger && trigger.isConnected) trigger.focus({ preventScroll: true });
      triggerRef.current = null;
    });
  }, [query.wid]);

  function markConflictCoordinate(
    command: ResearchCommand,
    localText: string,
    wid: string | null,
    vid: string | null,
    step: number | null,
  ) {
    setConflict({
      target: command.target,
      operationId: command.operationId,
      localText,
      submittedRevision: command.expectedRevision,
      wid,
      vid,
      step,
    });
  }

  async function runCommand(
    command: ResearchCommand,
    opts: {
      draft?: string;
      onSuccess?: (receipt: ResearchReceipt) => void;
      busyKey?: string;
      onConflict?: (command: ResearchCommand, localText: string, code: string) => void;
    } = {},
  ): Promise<CommandOutcome> {
    if (!writeEnabled) {
      toast.info("当前为只读模式，不能保存个人记录");
      return "rejected";
    }
    const record = registry.reserve(command, opts.draft);
    if (!record) {
      toast.info("上一次修改仍在等待确认，请先核对结果");
      return "skipped";
    }
    if (opts.busyKey) setBusyTarget(opts.busyKey);
    try {
      const result = await sendCommand(command);
      const classification = classifyCommandResult(
        result.ok
          ? { status: 200, receipt: result.receipt }
          : formatFailureOutcome(result),
      );
      if (classification.kind === "ok") {
        registry.resolve(command.operationId, classification.receipt);
        opts.onSuccess?.(classification.receipt);
        registry.forget(command.operationId);
        return "ok";
      }
      if (classification.kind === "unknown") {
        registry.markPending(command.operationId, opts.draft);
        toast.info("结果待确认，请核对原操作；不会自动重试");
        return "pending";
      }
      registry.release(command.operationId);
      if (classification.kind === "conflict") {
        opts.onConflict?.(command, opts.draft ?? "", classification.code);
        return "conflict";
      }
      if (classification.kind === "operation_conflict") {
        toast.error("操作编号冲突，请核对原操作");
        return "conflict_operation";
      }
      if (classification.code === "RESEARCH_WRITE_DISABLED" || classification.code === "RESEARCH_DISABLED") {
        toast.info("当前不能保存（写入已关闭）");
        return "rejected";
      }
      if (classification.code === "TOO_LARGE") {
        toast.info("内容过长，未保存；请缩短后重试");
        return "rejected";
      }
      if (classification.code === "INVALID_INPUT") {
        toast.info("输入无效，未保存");
        return "rejected";
      }
      toast.info(classification.code === "NOT_FOUND" ? "目标不存在，请重新读取" : "操作未接受");
      return "rejected";
    } finally {
      if (opts.busyKey) setBusyTarget(null);
    }
  }

  const detailDraft = currentDraft();
  const viewWid = detail?.work.wid ?? null;
  const viewVid = detail?.current.vid ?? null;
  const viewStep = detail ? detailDraft.step : null;
  useEffect(() => {
    viewStateRef.current = { wid: viewWid, vid: viewVid, step: viewStep };
  }, [viewWid, viewVid, viewStep]);

  if (!researchEnabled) {
    return (
      <div className="farm-panel rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)] p-6 text-sm text-[var(--farm-muted)]" role="status">
        科研功能尚未启用。
      </div>
    );
  }

  if (screen === "preferences" && !preferences) {
    return (
      <div className="space-y-3">
        <button type="button" onClick={() => setScreen("list")} className="min-h-11 text-sm text-[var(--farm-green)] underline">← 取消并返回</button>
        {preferenceError ? (
          <p className="farm-alert-error px-3 py-2 text-xs" role="alert">
            {preferenceError}
            <button type="button" onClick={() => void loadPreferences()} className="ml-2 underline">重新读取</button>
          </p>
        ) : (
          <p className="py-6 text-center text-sm text-[var(--farm-muted)]" role="status">正在读取关注配置…</p>
        )}
      </div>
    );
  }

  if (screen === "preferences" && preferences) {
    return (
      <PreferencesEditor
        preferences={preferences}
        writeEnabled={writeEnabled}
        busy={registry.unresolved().some((r) => r.command.target === "preferences")}
        onBack={() => setScreen("list")}
        onSave={async (config, revision) => {
          const command = replacePreferencesCommand(config, revision);
          const outcome = await runCommand(command, {
            draft: JSON.stringify(config),
            onSuccess: (receipt) => {
              setPreferences({ revision: receipt.revision, config });
              toast.success("下期偏好已保存 · 本期不改");
            },
          });
          return outcome === "ok";
        }}
      />
    );
  }

  const activeTempMode = detail
    ? (tempMode && tempMode.wid === detail.work.wid && tempMode.vid === detail.current.vid
        ? tempMode.mode
        : query.mode && query.wid === detail.work.wid && query.vid === detail.current.vid
          ? query.mode
          : null)
    : null;
  const linkedObjects: ResearchObject[] = detail
    ? detail.links.map((l) => ({ oid: l.oid, kind: l.kind, label: l.label, revision: l.revision }))
    : [];
  const conflictMatchesDetail = Boolean(
    conflict && detail
      && conflict.target === `work:${detail.work.wid}`
      && conflict.wid === detail.work.wid
      && conflict.vid === detail.current.vid
      && conflict.step === detailDraft.step,
  );
  const detailConflict = conflictMatchesDetail && conflict && detail
    ? {
        localText: conflict.localText,
        serverText: detail.reading.notes[detailDraft.step - 1]?.text ?? "",
        onTakeServer: () => {
          const serverText = detail.reading.notes[detailDraft.step - 1]?.text ?? "";
          draftStore.put(detail.work.wid, detail.current.vid, detailDraft.step, serverText, serverText, detail.library.revision);
          setConflict(null);
        },
        onRetry: () => {
          const text = conflict.localText;
          const step = detailDraft.step;
          const wid = detail.work.wid;
          const vid = detail.current.vid;
          const key = draftKey(wid, vid, step);
          const entry = draftStore.snapshot()[key];
          const serverText = detail.reading.notes[step - 1]?.text ?? "";
          if (entry) {
            draftStore.replace({
              ...draftStore.snapshot(),
              [key]: chooseLocalDraft(entry, serverText, detail.library.revision),
            });
          }
          const command = pauseCheckpoint(
            wid, vid, step, text,
            detail.reading.notes[step - 1]?.locator ?? "", detail.library.revision,
          );
          setConflict(null);
          draftStore.beginSave(wid, vid, step, text);
          void runCommand(command, {
            busyKey: wid,
            draft: text,
            onConflict: (failed, localText) => {
              draftStore.abortSave(wid, vid, step);
              markConflictCoordinate(failed, localText, wid, vid, step);
              toast.info("内容又已更新，请再次比较后决定");
              refreshDetail();
              list.reload();
            },
            onSuccess: (receipt) => {
              applySavedNote(detail, wid, vid, step, text, receipt.revision);
              refreshDetail();
              list.reload();
              toast.success("已保存当前阶段");
            },
          });
        },
      }
    : null;

  function currentLocator(step: number): string {
    return detail?.reading.notes[step - 1]?.locator ?? "";
  }

  function applySavedNote(
    targetDetail: NonNullable<typeof detail>,
    wid: string,
    vid: string,
    step: number,
    submittedText: string,
    revision: number,
  ) {
    const notes = targetDetail.reading.notes.map((n, i) => (i === step - 1 ? { ...n, text: submittedText } : n));
    draftStore.confirmSave(wid, vid, step, submittedText, revision);
    if (detailState.detail?.work.wid === wid && detailState.detail.current.vid === vid) {
      detailState.setDetail({
        ...targetDetail,
        library: { ...targetDetail.library, revision },
        reading: { ...targetDetail.reading, notes },
      });
    }
  }

  return (
    <div>
      {screen === "list" && !query.wid && (
        <div className="mb-2 flex justify-end">
          <button
            type="button"
            onClick={() => {
              setPreferences(null);
              setScreen("preferences");
            }}
            className="min-h-11 rounded-xl border border-[var(--farm-line)] bg-[var(--farm-paper)] px-3 text-sm text-[var(--farm-ink)]"
          >
            我的关注
          </button>
        </div>
      )}
      {query.wid ? (
        <WorkDetail
          detail={detail}
          status={detailState.status}
          errorCode={detailState.errorCode}
          writeEnabled={writeEnabled && !list.stale && !list.refreshing && detailState.status !== "failed"}
          busy={Boolean(busyTarget)}
          savingLabel={savingLabel}
          draft={detailDraft}
          libraryRevision={detail?.library.revision ?? 0}
          linkedObjects={linkedObjects}
          viewMode={activeTempMode}
          conflict={detailConflict}
          onBack={backToList}
          onRetry={() => refreshDetail(listSnapshotRef.current)}
          onMode={(mode) => {
            if (!detail) return;
            if (mode === "light" && shouldAskBeforeSwitch(
              { dirty: detailDraft.dirty, text: detailDraft.text },
              detail.reading.notes[detailDraft.step - 1]?.text ?? "",
            )) {
              const ok = window.confirm("当前有未保存的精读草稿，切换到轻读后仍会保留。继续？");
              if (!ok) return;
            }
            // Temporary viewing mode writes nothing; only explicit remember persists.
            setTempMode({ wid: detail.work.wid, vid: detail.current.vid, mode });
            updateQuery({ mode });
          }}
          onRememberMode={() => {
            if (!detail || !activeTempMode) return;
            const mode = activeTempMode;
            const command = modeCommand(detail.work.wid, mode, detail.library.revision);
            void runCommand(command, {
              busyKey: detail.work.wid,
              onSuccess: (receipt) => {
                setTempMode(null);
                updateQuery({ mode: null });
                detailState.setDetail({
                  ...detail,
                  library: { ...detail.library, revision: receipt.revision, mode },
                });
                refreshDetail();
                list.reload();
              },
            });
          }}
          onResetMode={() => {
            if (!detail) return;
            const command = modeCommand(detail.work.wid, null, detail.library.revision);
            void runCommand(command, {
              busyKey: detail.work.wid,
              onSuccess: (receipt) => {
                setTempMode(null);
                updateQuery({ mode: null });
                detailState.setDetail({
                  ...detail,
                  library: { ...detail.library, revision: receipt.revision, mode: null },
                });
                refreshDetail();
              },
            });
          }}
          onFlags={(key) => {
            if (!detail) return;
            const nextSaved = key === "saved" ? !detail.library.saved : detail.library.saved;
            const nextLater = key === "later" ? !detail.library.later : detail.library.later;
            const command = flagsCommand(detail.work.wid, nextSaved, nextLater, detail.library.revision);
            void runCommand(command, {
              busyKey: detail.work.wid,
              onSuccess: () => {
                refreshDetail();
                list.reload();
              },
            });
          }}
          onStep={(step) => chooseStep(step)}
          onText={(text) => setDraftFor(detailDraft.step, text)}
          onSavePause={() => {
            if (!detail) return;
            const wid = detail.work.wid;
            const vid = detail.current.vid;
            const step = detailDraft.step;
            const submittedText = detailDraft.text;
            const remoteText = detail.reading.notes[step - 1]?.text ?? "";
            const entry = draftStore.snapshot()[draftKey(wid, vid, step)];
            if (!canSubmitWithoutChoice(entry, remoteText)) {
              markConflictCoordinate(
                pauseCheckpoint(wid, vid, step, submittedText, currentLocator(step), detail.library.revision),
                submittedText, wid, vid, step,
              );
              toast.info("远端内容已变化，请先比较后再保存");
              return;
            }
            const command = pauseCheckpoint(
              wid, vid, step, submittedText, currentLocator(step), detail.library.revision,
            );
            draftStore.beginSave(wid, vid, step, submittedText);
            setSavingLabel("正在保存…");
            void (async () => {
              try {
                let outcome: CommandOutcome = "rejected";
                outcome = await runCommand(command, {
                  busyKey: wid,
                  draft: submittedText,
                  onConflict: (failed, localText) => {
                    draftStore.abortSave(wid, vid, step);
                    markConflictCoordinate(failed, localText, wid, vid, step);
                    toast.info("内容已更新，请核对后重试");
                    refreshDetail();
                    list.reload();
                  },
                  onSuccess: (receipt) => {
                    applySavedNote(detail, wid, vid, step, submittedText, receipt.revision);
                    refreshDetail();
                    list.reload();
                    toast.success("已保存当前阶段");
                  },
                });
                if (outcome !== "ok") draftStore.abortSave(wid, vid, step);
                if (outcome !== "ok" && outcome !== "pending") setSavingLabel(null);
              } finally {
                setSavingLabel(null);
              }
            })();
          }}
          onSaveAndContinue={() => {
            if (!detail) return;
            const wid = detail.work.wid;
            const vid = detail.current.vid;
            const step = detailDraft.step;
            const submittedText = detailDraft.text;
            const remoteText = detail.reading.notes[step - 1]?.text ?? "";
            const entry = draftStore.snapshot()[draftKey(wid, vid, step)];
            if (!canSubmitWithoutChoice(entry, remoteText)) {
              markConflictCoordinate(
                pauseCheckpoint(wid, vid, step, submittedText, currentLocator(step), detail.library.revision),
                submittedText, wid, vid, step,
              );
              toast.info("远端内容已变化，请先比较后再保存");
              return;
            }
            const first = pauseCheckpoint(
              wid, vid, step, submittedText, currentLocator(step), detail.library.revision,
            );
            draftStore.beginSave(wid, vid, step, submittedText);
            const start = async () => {
              setSavingLabel("正在保存记录…");
              let firstOutcome: CommandOutcome = "rejected";
              let confirmedRevision: number | null = null;
              firstOutcome = await runCommand(first, {
                busyKey: wid,
                draft: submittedText,
                onConflict: (failed, localText) => {
                  draftStore.abortSave(wid, vid, step);
                  markConflictCoordinate(failed, localText, wid, vid, step);
                  toast.info("内容已更新，请核对后重试");
                  refreshDetail();
                  list.reload();
                },
                onSuccess: (receipt) => {
                  confirmedRevision = receipt.revision;
                  applySavedNote(detail, wid, vid, step, submittedText, receipt.revision);
                },
              });
              if (firstOutcome !== "ok") draftStore.abortSave(wid, vid, step);
              if (firstOutcome === "pending") {
                setSavingLabel(null);
                return;
              }
              if (firstOutcome !== "ok") {
                setSavingLabel(null);
                return;
              }
              const current = viewStateRef.current;
              if (current.wid !== wid || current.vid !== vid || current.step !== step) {
                setSavingLabel(null);
                refreshDetail();
                list.reload();
                toast.info("记录已保存；页面已切换，书签未移动");
                return;
              }
              if (confirmedRevision === null) {
                setSavingLabel(null);
                return;
              }
              const nextStep = Math.min(6, step + 1);
              const second = stageCommand(wid, vid, nextStep, confirmedRevision);
              setSavingLabel("正在移动书签…");
              const moved = await runCommand(second, {
                busyKey: wid,
                onSuccess: (receipt) => {
                  if (viewStateRef.current.wid === wid && viewStateRef.current.vid === vid) {
                    draftStore.replace({
                      ...draftStore.snapshot(),
                      [draftKey(wid, vid, 0)]: { step: nextStep, text: "", dirty: false, originalText: "", baseRevision: receipt.revision },
                    });
                  }
                  refreshDetail();
                  list.reload();
                  toast.success("已保存并移动到下一阶段");
                },
              });
              if (moved !== "ok") {
                const message = moved === "pending"
                  ? "记录已存，书签移动结果待确认；可在上方核对第二条命令"
                  : "记录已存，书签未移动";
                toast.info(message);
                refreshDetail();
                list.reload();
              }
              setSavingLabel(null);
            };
            void start();
          }}
          onOriginal={(value) => {
            if (!detail) return;
            const command = readingBooleanCommand(detail.work.wid, "setOriginal", detail.current.vid, value, detail.library.revision);
            void runCommand(command, {
              busyKey: detail.work.wid,
              onSuccess: () => refreshDetail(),
            });
          }}
          onLightDone={(value) => {
            if (!detail) return;
            const command = readingBooleanCommand(detail.work.wid, "setLightDone", detail.current.vid, value, detail.library.revision);
            void runCommand(command, {
              busyKey: detail.work.wid,
              onSuccess: () => refreshDetail(),
            });
          }}
          onFinished={(value) => {
            if (!detail) return;
            const reading = detail.reading;
            if (value && !mayFinish(reading.stage, reading.original, reading.finished)) {
              toast.info("需要自报读过本版原文并停在第 6 阶段，才能确认结束");
              return;
            }
            const command = readingBooleanCommand(detail.work.wid, "setFinished", detail.current.vid, value, detail.library.revision);
            void runCommand(command, {
              busyKey: detail.work.wid,
              onSuccess: () => {
                refreshDetail();
                list.reload();
              },
            });
          }}
          onPreview={() => setPreviewOpen(true)}
          onOpenVersion={(vid) => {
            if (detail) {
              setTempMode(null);
              setConflict(null);
              updateQuery({ wid: detail.work.wid, vid, iid: null, mode: null });
            }
          }}
          onLink={() => setLinkOpen(true)}
          onUnlink={(oid) => {
            if (!detail) return;
            const command = linkCommand(detail.work.wid, detail.current.vid, oid, false, detail.library.revision);
            void runCommand(command, {
              busyKey: detail.work.wid,
              onSuccess: () => {
                refreshDetail();
                void loadObjects();
              },
            });
          }}
        />
      ) : (
        <BriefList
          page={list.page}
          view={query.view}
          preferences={preferences}
          onOpenPreferences={() => {
            setPreferences(null);
            setScreen("preferences");
          }}
          status={list.status}
          error={list.error}
          stale={list.stale}
          refreshing={list.refreshing}
          writeEnabled={writeEnabled && !list.stale && !list.refreshing && list.status === "ready"}
          busyTarget={busyTarget}
          linkedOid={query.oid}
          linkedPickOpen={linkedPickOpen}
          linkedObjects={objects?.items ?? []}
          objectsLoading={objectsLoading}
          objectsError={objectsError}
          onRetryObjects={() => void loadObjects()}
          onChooseLinkedOpen={() => {
            setLinkedPickOpen(true);
            void loadObjects();
          }}
          onChooseLinked={(oid) => {
            setLinkedPickOpen(false);
            updateQuery({ view: "linked", oid });
          }}
          onCancelLinkedPick={() => setLinkedPickOpen(false)}
          onView={(view) => {
            if (view === "linked") {
              if (query.oid) {
                updateQuery({ view });
              } else {
                setLinkedPickOpen(true);
                void loadObjects();
              }
              return;
            }
            setLinkedPickOpen(false);
            updateQuery({ view, oid: null });
          }}
          onOpen={openWork}
          onLoadMore={list.loadMore}
          onRetry={list.reload}
          onToggleFlag={(item, key) => {
            const saved = key === "saved" ? !item.saved : item.saved;
            const later = key === "later" ? !item.later : item.later;
            const command = flagsCommand(item.wid, saved, later, item.revision);
            void runCommand(command, {
              busyKey: item.wid,
              onSuccess: () => {
                list.applyItem({ wid: item.wid, vid: item.vid, saved, later, revision: item.revision + 1 });
                list.reload();
              },
            });
          }}
          onDone={(item) => {
            const command = readingBooleanCommand(item.wid, "setLightDone", item.vid, true, item.revision);
            void runCommand(command, {
              busyKey: item.wid,
              onSuccess: () => {
                toast.info("轻读已结束 · 未标记全文已读");
                list.reload();
              },
            });
          }}
        />
      )}

      <ObjectLinkDialog
        open={linkOpen}
        objects={objects?.items ?? []}
        linked={detail?.links.map((l) => l.oid) ?? []}
        writeEnabled={writeEnabled}
        busy={Boolean(busyTarget)}
        error={objectsError}
        onRetry={() => void loadObjects()}
        onClose={() => setLinkOpen(false)}
        onLinkExisting={(oid) => {
          if (!detail) return;
          const command = linkCommand(detail.work.wid, detail.current.vid, oid, true, detail.library.revision);
          void runCommand(command, {
            busyKey: detail.work.wid,
            onSuccess: () => {
              setLinkOpen(false);
              refreshDetail();
              void loadObjects();
              toast.success("已关联");
            },
          });
        }}
        onCreate={(kind, label) => {
          if (!detail) return;
          const oid = newOperationId();
          const create = createObjectCommand(oid, kind, label);
          const link = (revision: number) => linkCommand(detail.work.wid, detail.current.vid, oid, true, revision);
          void (async () => {
            const created = await runCommand(create, { busyKey: "object" });
            if (created !== "ok") return;
            void loadObjects();
            const targetRev = detail.library.revision;
            const linked = await runCommand(link(targetRev), {
              busyKey: detail.work.wid,
              onSuccess: () => {
                setLinkOpen(false);
                refreshDetail();
                void loadObjects();
                toast.success("已关联");
              },
            });
            if (linked !== "ok") {
              toast.info("对象已创建，但关联尚未确认；可在已有列表点击关联重试，不会重复创建对象");
              setLinkOpen(true);
              void loadObjects();
            }
          })();
        }}
      />
      <ReadingPreviewDialog
        open={previewOpen}
        preview={detail ? previewReading(
          detail,
          { vid: detail.current.vid, mode: activeTempMode ?? (detailDraft.dirty ? "deep" : "light"), step: detailDraft.step, text: detailDraft.text, dirty: detailDraft.dirty },
          detail.reading,
          objects?.items ?? [],
          drafts,
        ) : null}
        onClose={() => setPreviewOpen(false)}
      />
      {preferenceError && <p className="farm-alert-error mt-2 px-3 py-2 text-xs" role="alert">{preferenceError}</p>}
    </div>
  );
}
