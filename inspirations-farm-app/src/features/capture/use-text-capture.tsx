"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/navigation";
import type { Priority } from "@/components/priority-picker";
import { toast } from "@/components/app-shell/toast";
import { useLogicalDay } from "@/components/app-shell/logical-day-provider";
import { apiFetch, apiOperation, AuthError, getOperationStatus } from "@/lib/api";
import { captureTarget } from "@/lib/capture-target";
import {
  createSourceId,
  DAILY_UPDATED_EVENT,
  INSPIRATION_UPDATED_EVENT,
  type DailyUpdatedDetail,
  type InspirationUpdatedDetail,
} from "@/lib/content-events";
import {
  errorDaySnapshot,
  responseToDaySnapshot,
  type DaySnapshot,
} from "@/lib/day-snapshot";
import { createRequestGate } from "@/lib/request-generation";
import { usePendingOperations, type OperationIntent } from "@/lib/use-pending-operations";

export type CaptureDestination = "note" | "inspiration";

export interface TextCaptureDraft {
  draftId: string;
  revision: number;
  raw: string;
  destination: CaptureDestination;
  priority: Priority;
  tags: string;
  targetDate: string;
}

export interface FrozenCapture {
  draftId: string;
  revision: number;
  raw: string;
  destination: CaptureDestination;
  priority: Priority;
  tags: string[];
  targetDate: string;
  operationId: string;
}

interface TextCaptureContextValue {
  open: boolean;
  draft: TextCaptureDraft;
  submitting: boolean;
  verifyingId: string | null;
  error: string | null;
  readFailed: boolean;
  refreshFailed: boolean;
  confirmDiscard: boolean;
  activeOperation: ReturnType<typeof usePendingOperations>["activeOperations"][number] | undefined;
  myPending: OperationIntent | undefined;
  otherSurfaceLock: OperationIntent | undefined;
  openSheet: (trigger?: HTMLElement | null) => void;
  requestClose: () => void;
  cancelDiscard: () => void;
  discardAndClose: () => void;
  setDestination: (destination: CaptureDestination) => void;
  setRaw: (raw: string) => void;
  setPriority: (priority: Priority) => void;
  setTags: (tags: string) => void;
  submit: () => Promise<void>;
  verify: (operation: OperationIntent) => Promise<void>;
  retryRead: () => Promise<void>;
  copyDraft: () => Promise<void>;
}

const TextCaptureContext = createContext<TextCaptureContextValue | null>(null);

function createDraftId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function freshDraft(targetDate: string): TextCaptureDraft {
  return {
    draftId: createDraftId(),
    revision: 0,
    raw: "",
    destination: "note",
    priority: "p2",
    tags: "",
    targetDate,
  };
}

function parseOwnerDraftId(owner: string | null): string | null {
  if (!owner?.startsWith("capture-sheet:")) return null;
  return owner.slice("capture-sheet:".length);
}

function parseTagList(raw: string): string[] {
  return raw
    .split(/[,，]/)
    .map((tag) => tag.trim())
    .filter(Boolean);
}

export function useTextCapture(): TextCaptureContextValue {
  const value = useContext(TextCaptureContext);
  if (!value) throw new Error("useTextCapture must be used within CaptureProvider");
  return value;
}

export function CaptureProvider({ children }: { children: React.ReactNode }) {
  const { viewDate } = useLogicalDay();
  const router = useRouter();
  const [sourceId] = useState(createSourceId);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<TextCaptureDraft>(() => freshDraft(viewDate));
  const [frozen, setFrozen] = useState<FrozenCapture | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [refreshFailedDate, setRefreshFailedDate] = useState<string | null>(null);
  const draftRef = useRef(draft);
  const viewDateRef = useRef(viewDate);
  const triggerRef = useRef<HTMLElement | null>(null);
  const snapshotGateRef = useRef(createRequestGate());
  const snapshotCacheRef = useRef<{ date: string; snapshot: DaySnapshot } | null>(null);

  const {
    activeOperations,
    pendingOperations,
    acquire,
    markPending,
    release,
    clear,
  } = usePendingOperations();

  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  useEffect(() => {
    viewDateRef.current = viewDate;
  }, [viewDate]);

  const ownerKey = `capture-sheet:${draft.draftId}`;
  const activeOperation = activeOperations.find((operation) => operation.owner === ownerKey);
  const myPending = pendingOperations.find((operation) => operation.owner === ownerKey);
  const otherSurfaceLock =
    draft.destination === "note"
      ? activeOperations.find(
          (operation) =>
            operation.intentKey === `addNote:${draft.targetDate}` &&
            operation.owner !== ownerKey
        )
      : undefined;
  const isBusy = submitting || verifyingId !== null;

  const updateDraft = useCallback((patch: Partial<TextCaptureDraft>) => {
    setDraft((current) => {
      const next = { ...current, ...patch, revision: current.revision + 1 };
      draftRef.current = next;
      return next;
    });
  }, []);

  const openSheet = useCallback(
    (trigger?: HTMLElement | null) => {
      if (trigger) triggerRef.current = trigger;
      const current = draftRef.current;
      const hasOwnActive = activeOperations.some(
        (operation) => operation.owner === `capture-sheet:${current.draftId}`
      );
      if (!current.raw && !hasOwnActive && !frozen && !submitting) {
        const next = freshDraft(viewDateRef.current);
        draftRef.current = next;
        setDraft(next);
      }
      setConfirmDiscard(false);
      setOpen(true);
    },
    [activeOperations, frozen, submitting]
  );

  useEffect(() => {
    function onOpenRequest() {
      openSheet();
    }
    window.addEventListener("farm:open-capture", onOpenRequest);
    return () => window.removeEventListener("farm:open-capture", onOpenRequest);
  }, [openSheet]);

  const restoreFocus = useCallback(() => {
    const trigger = triggerRef.current;
    if (trigger && trigger.isConnected) {
      trigger.focus();
    }
  }, []);

  const requestClose = useCallback(() => {
    const current = draftRef.current;
    const ownActive = activeOperations.some(
      (operation) => operation.owner === `capture-sheet:${current.draftId}`
    );
    if (!ownActive && !submitting && current.raw.trim()) {
      setConfirmDiscard(true);
      return;
    }
    setOpen(false);
    setConfirmDiscard(false);
    requestAnimationFrame(restoreFocus);
  }, [activeOperations, restoreFocus, submitting]);

  const cancelDiscard = useCallback(() => {
    setConfirmDiscard(false);
  }, []);

  const discardAndClose = useCallback(() => {
    setDraft(freshDraft(viewDateRef.current));
    setFrozen(null);
    setError(null);
    setReadFailed(false);
    setRefreshFailed(false);
    setRefreshFailedDate(null);
    setConfirmDiscard(false);
    setOpen(false);
    requestAnimationFrame(restoreFocus);
  }, [restoreFocus]);

  const setDestination = useCallback(
    (destination: CaptureDestination) => {
      if (isBusy || activeOperation || myPending) return;
      if (draftRef.current.destination === destination) return;
      updateDraft({ destination });
    },
    [activeOperation, isBusy, myPending, updateDraft]
  );

  const setRaw = useCallback(
    (raw: string) => {
      if (isBusy || activeOperation || myPending) return;
      updateDraft({ raw });
    },
    [activeOperation, isBusy, myPending, updateDraft]
  );

  const setPriority = useCallback(
    (priority: Priority) => {
      if (isBusy || activeOperation || myPending) return;
      updateDraft({ priority });
    },
    [activeOperation, isBusy, myPending, updateDraft]
  );

  const setTags = useCallback(
    (tags: string) => {
      if (isBusy || activeOperation || myPending) return;
      updateDraft({ tags });
    },
    [activeOperation, isBusy, myPending, updateDraft]
  );

  const readNoteSnapshot = useCallback(async (targetDate: string): Promise<DaySnapshot> => {
    const token = snapshotGateRef.current.begin();
    try {
      const res = await apiFetch(`/api/daily?date=${encodeURIComponent(targetDate)}`);
      let payload: unknown = null;
      try {
        payload = await res.json();
      } catch {
        payload = null;
      }
      if (!snapshotGateRef.current.isLatest(token)) {
        return errorDaySnapshot(targetDate, "stale");
      }
      return res.ok
        ? responseToDaySnapshot(targetDate, payload)
        : errorDaySnapshot(targetDate, `read-failed-${res.status}`);
    } catch (err) {
      if (err instanceof AuthError) throw err;
      return errorDaySnapshot(targetDate, "read-failed");
    }
  }, []);

  const refreshAfterNoteCommit = useCallback(
    async (targetDate: string): Promise<boolean> => {
      const snapshot = await readNoteSnapshot(targetDate);
      if (snapshot.status === "ready" && snapshot.path && snapshot.sha && typeof snapshot.content === "string") {
        window.dispatchEvent(
          new CustomEvent<DailyUpdatedDetail>(DAILY_UPDATED_EVENT, {
            detail: {
              sourceId,
              date: targetDate,
              path: snapshot.path,
              sha: snapshot.sha,
              content: snapshot.content,
            },
          })
        );
        snapshotCacheRef.current = { date: targetDate, snapshot };
        return true;
      }
      if (snapshot.status === "missing") return true;
      return false;
    },
    [readNoteSnapshot, sourceId]
  );

  const clearDraftIfMatches = useCallback(
    (submitted: FrozenCapture | null, operation: OperationIntent | null) => {
      const current = draftRef.current;
      const expectedDraftId = submitted?.draftId ?? parseOwnerDraftId(operation?.owner ?? null);
      const expectedRaw = submitted?.raw ?? operation?.draft ?? null;
      if (!expectedDraftId || current.draftId !== expectedDraftId) return;
      if (expectedRaw !== null && current.raw !== expectedRaw) return;
      if (submitted && current.revision !== submitted.revision) return;
      const next = freshDraft(viewDateRef.current);
      draftRef.current = next;
      setDraft(next);
      setFrozen(null);
    },
    []
  );

  const retryRead = useCallback(async () => {
    if (refreshFailedDate) {
      setError(null);
      const snapshot = await readNoteSnapshot(refreshFailedDate);
      if (snapshot.status === "ready" && snapshot.path && snapshot.sha && typeof snapshot.content === "string") {
        setRefreshFailed(false);
        setRefreshFailedDate(null);
        window.dispatchEvent(
          new CustomEvent<DailyUpdatedDetail>(DAILY_UPDATED_EVENT, {
            detail: {
              sourceId,
              date: refreshFailedDate,
              path: snapshot.path,
              sha: snapshot.sha,
              content: snapshot.content,
            },
          })
        );
        toast.success("已重新读取原日期");
        return;
      }
      setRefreshFailed(true);
      setError("已保存，刷新失败，请重新读取");
      return;
    }
    const current = draftRef.current;
    if (current.destination !== "note") return;
    setError(null);
    setReadFailed(false);
    const snapshot = await readNoteSnapshot(current.targetDate);
    if (captureTarget(snapshot, current.targetDate, "addNote")) {
      snapshotCacheRef.current = { date: current.targetDate, snapshot };
      return;
    }
    setReadFailed(true);
    setError("读取失败，请重试");
    }, [readNoteSnapshot, refreshFailedDate, sourceId]);

  const submit = useCallback(async () => {
    const current = draftRef.current;
    if (isBusy || activeOperation || myPending || otherSurfaceLock) return;
    const text = current.raw.trim();
    if (!text) return;
    if (text.length > 10000) {
      setError("内容过长（最多 10,000 字符）");
      return;
    }
    const tagList = parseTagList(current.tags);
    if (current.destination === "inspiration") {
      if (tagList.length > 10 || tagList.some((tag) => tag.length > 50)) {
        setError("标签最多 10 个，且每个不超过 50 字符");
        return;
      }
    }
    if (current.destination === "note" && current.targetDate !== viewDateRef.current) {
      setError(`原记录属于 ${current.targetDate}，请先返回原日核对后再保存`);
      return;
    }

    const operation = acquire(
      current.destination === "note"
        ? {
            intentKey: `addNote:${current.targetDate}`,
            kind: "addNote",
            targetDate: current.targetDate,
            draft: current.raw,
            owner: `capture-sheet:${current.draftId}`,
          }
        : {
            intentKey: `capture-sheet:inspiration:${current.draftId}`,
            kind: "createInspiration",
            targetDate: null,
            draft: current.raw,
            owner: `capture-sheet:${current.draftId}`,
          }
    );
    if (!operation) return;

    const frozenSubmission: FrozenCapture = {
      draftId: current.draftId,
      revision: current.revision,
      raw: current.raw,
      destination: current.destination,
      priority: current.priority,
      tags: tagList,
      targetDate: current.targetDate,
      operationId: operation.operationId,
    };
    setFrozen(frozenSubmission);
    setSubmitting(true);
    setError(null);
    setReadFailed(false);
    try {
      let baseRevision: string | null = null;
      if (current.destination === "note") {
        let snapshot =
          snapshotCacheRef.current?.date === current.targetDate
            ? snapshotCacheRef.current.snapshot
            : null;
        if (!snapshot || !captureTarget(snapshot, current.targetDate, "addNote")) {
          snapshot = await readNoteSnapshot(current.targetDate);
        }
        const target = captureTarget(snapshot, current.targetDate, "addNote");
        if (!target) {
          release(operation);
          setFrozen(null);
          setReadFailed(true);
          setError("读取失败，请重试");
          return;
        }
        snapshotCacheRef.current = { date: current.targetDate, snapshot };
        baseRevision = target.baseRevision;
      }

      const result =
        current.destination === "note"
          ? await apiOperation(
              "addNote",
              { content: text },
              {
                operationId: operation.operationId,
                targetDate: current.targetDate,
                baseRevision,
              }
            )
          : await apiOperation(
              "createInspiration",
              { content: text, priority: current.priority, tags: tagList },
              {
                operationId: operation.operationId,
                targetDate: null,
                baseRevision: null,
              }
            );
      if (result.state === "pending_verification") {
        markPending(operation);
        return;
      }
      if (result.operationId && result.operationId !== operation.operationId) {
        markPending(operation);
        setError("回执与原操作不一致，请核对结果");
        return;
      }
      release(operation);
      if (result.ok) {
        if (current.destination === "note") {
          const contentValue = result.result?.content;
          const sha = String(result.result?.sha ?? "");
          const path = String(result.result?.path ?? "");
          let refreshed = true;
          if (result.state !== "duplicate" && typeof contentValue === "string" && contentValue) {
            const next = responseToDaySnapshot(current.targetDate, {
              ok: true,
              exists: true,
              path,
              sha,
              content: contentValue,
            });
            if (next.status === "ready") {
              snapshotCacheRef.current = { date: current.targetDate, snapshot: next };
              window.dispatchEvent(
                new CustomEvent<DailyUpdatedDetail>(DAILY_UPDATED_EVENT, {
                  detail: { sourceId, date: current.targetDate, path, sha, content: contentValue },
                })
              );
            } else {
              refreshed = false;
            }
          } else {
            refreshed = await refreshAfterNoteCommit(current.targetDate);
          }
          clearDraftIfMatches(frozenSubmission, null);
          if (!refreshed) {
            setRefreshFailed(true);
            setRefreshFailedDate(current.targetDate);
            setError("已保存，刷新失败，请重新读取");
            return;
          }
          toast.success("已保存杂记");
        } else {
          clearDraftIfMatches(frozenSubmission, null);
          toast.success("已种下灵感 🌱");
          window.dispatchEvent(
            new CustomEvent<InspirationUpdatedDetail>(INSPIRATION_UPDATED_EVENT, {
              detail: { sourceId },
            })
          );
          router.refresh();
        }
        setOpen(false);
        requestAnimationFrame(restoreFocus);
      } else {
        const conflict = result.code === "STALE_REVISION" || result.code === "HEAD_CONFLICT";
        if (conflict && current.destination === "note") {
          const snapshot = await readNoteSnapshot(current.targetDate);
          if (captureTarget(snapshot, current.targetDate, "addNote")) {
            snapshotCacheRef.current = { date: current.targetDate, snapshot };
          } else {
            setReadFailed(true);
          }
          setError("操作冲突，已重新读取，请确认后重试");
        } else {
          setError(
            result.error ??
              (current.destination === "note" ? "Failed to add note" : "Failed to create")
          );
        }
      }
    } catch (err) {
      if (err instanceof AuthError) {
        release(operation);
        return;
      }
      markPending(operation);
    } finally {
      setSubmitting(false);
    }
    }, [acquire, activeOperation, clearDraftIfMatches, isBusy, markPending, myPending, otherSurfaceLock, readNoteSnapshot, refreshAfterNoteCommit, release, restoreFocus, router, snapshotCacheRef, sourceId]);

  const verify = useCallback(async (operation: OperationIntent) => {
    if (verifyingId) return;
    setVerifyingId(operation.operationId);
    setError(null);
    try {
      const status = await getOperationStatus(operation.operationId);
      if (status.state !== "committed") {
        setError("结果仍未确认，请稍后重新核对");
        return;
      }
      clear(operation.operationId);
      if (operation.kind === "addNote" && operation.targetDate) {
        const refreshed = await refreshAfterNoteCommit(operation.targetDate);
        const expected = frozen && frozen.operationId === operation.operationId ? frozen : null;
        if (expected) {
          clearDraftIfMatches(expected, operation);
        } else {
          const draftId = parseOwnerDraftId(operation.owner);
          const current = draftRef.current;
          if (
            draftId &&
            current.draftId === draftId &&
            (operation.draft === null || current.raw === operation.draft)
          ) {
            const next = freshDraft(viewDateRef.current);
            draftRef.current = next;
            setDraft(next);
            setFrozen(null);
          }
        }
        if (!refreshed) {
          setRefreshFailed(true);
          setRefreshFailedDate(operation.targetDate);
          setError("已保存，刷新失败，请重新读取");
          return;
        }
        toast.success("已保存杂记");
      } else if (operation.kind === "createInspiration") {
        const expected = frozen && frozen.operationId === operation.operationId ? frozen : null;
        if (expected) {
          clearDraftIfMatches(expected, operation);
        } else {
          const draftId = parseOwnerDraftId(operation.owner);
          const current = draftRef.current;
          if (
            draftId &&
            current.draftId === draftId &&
            (operation.draft === null || current.raw === operation.draft)
          ) {
            const next = freshDraft(viewDateRef.current);
            draftRef.current = next;
            setDraft(next);
            setFrozen(null);
          }
        }
        toast.success("已种下灵感 🌱");
        window.dispatchEvent(
          new CustomEvent<InspirationUpdatedDetail>(INSPIRATION_UPDATED_EVENT, {
            detail: { sourceId },
          })
        );
        router.refresh();
      }
      setOpen(false);
      requestAnimationFrame(restoreFocus);
    } catch (err) {
      if (!(err instanceof AuthError)) setError("核对失败，请稍后重试");
    } finally {
      setVerifyingId(null);
    }
    }, [clear, clearDraftIfMatches, frozen, refreshAfterNoteCommit, restoreFocus, router, sourceId, verifyingId]);

  const copyDraft = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(draftRef.current.raw);
      toast.info("已复制文字");
    } catch {
      setError("复制失败，请手动选择文字");
    }
    }, []);

  const value = useMemo<TextCaptureContextValue>(
    () => ({
      open,
      draft,
      submitting,
      verifyingId,
      error,
      readFailed,
      refreshFailed,
      confirmDiscard,
      activeOperation,
      myPending,
      otherSurfaceLock,
      openSheet,
      requestClose,
      cancelDiscard,
      discardAndClose,
      setDestination,
      setRaw,
      setPriority,
      setTags,
      submit,
      verify,
      retryRead,
      copyDraft,
    }),
    [
      activeOperation,
      cancelDiscard,
      confirmDiscard,
      copyDraft,
      discardAndClose,
      draft,
      error,
      myPending,
      open,
      openSheet,
      otherSurfaceLock,
      readFailed,
      refreshFailed,
      requestClose,
      retryRead,
      setDestination,
      setPriority,
      setRaw,
      setTags,
      submit,
      submitting,
      verifyingId,
      verify,
    ]
  );

  return <TextCaptureContext.Provider value={value}>{children}</TextCaptureContext.Provider>;
}
