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
import { draftKey, keepUnsentDrafts, mayFinish, type DraftMap } from "./reading-model";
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
import { useResearchPending, useResearchPendingRegistry } from "./research-provider";
import { RESEARCH_PENDING_EVENT } from "./pending-events";

function sameOriginRequest(url: string, init?: RequestInit) {
  return fetch(url, { ...init, credentials: "same-origin" });
}

async function sendCommand(command: ResearchCommand): Promise<
  { ok: true; receipt: ResearchReceipt } | { ok: false; pending: true; code: "PENDING" } | { ok: false; pending: false; code: string }
> {
  try {
    const result = await postResearchCommand("/api/research/commands", command, {
      request: sameOriginRequest,
      signal: new AbortController().signal,
      budgetMs: 3000,
    });
    if (result.status === 200 && result.receipt) return { ok: true, receipt: result.receipt };
    return { ok: false, pending: false, code: result.code ?? "CONFLICT" };
  } catch {
    return { ok: false, pending: true, code: "PENDING" };
  }
}

export function ResearchView({
  researchEnabled,
  writeEnabled,
}: {
  researchEnabled: boolean;
  writeEnabled: boolean;
}) {
  const [query, setQuery] = useState<ResearchQuery>(EMPTY_RESEARCH_QUERY);
  const [screen, setScreen] = useState<"list" | "preferences">("list");
  const [preferences, setPreferences] = useState<ResearchPreferences | null>(null);
  const [preferenceError, setPreferenceError] = useState<string | null>(null);
  const [objects, setObjects] = useState<ResearchObjects | null>(null);
  const [draftMap, setDraftMap] = useState<DraftMap>({});
  const [savingLabel, setSavingLabel] = useState<string | null>(null);
  const [busyTarget, setBusyTarget] = useState<string | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const registry = useResearchPendingRegistry();
  const pendingRecords = useResearchPending();
  const lastScrollRef = useRef(0);

  const list = useResearchList(researchEnabled, query);
  const snapshot = list.page?.snapshot ?? null;
  const listReloadRef = useRef(list.reload);
  useEffect(() => {
    listReloadRef.current = list.reload;
  }, [list.reload]);
  const onSnapshotChanged = useCallback(() => {
    listReloadRef.current();
  }, []);
  const detailState = useResearchDetail(researchEnabled, query.wid, query.vid, null, onSnapshotChanged);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const timer = setTimeout(() => {
      setQuery(parseResearchQuery(new URL(window.location.href).searchParams));
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    const onResolved = (event: Event) => {
      const { operationId } = (event as CustomEvent<{ operationId: string }>).detail;
      const record = registry.snapshot().find((r) => r.operationId === operationId);
      if (!record) return;
      if (record.command.target === "preferences") void loadPreferences();
      else if (record.command.target.startsWith("object:")) void loadObjects();
      else {
        detailState.refresh(null);
        list.reload();
      }
    };
    window.addEventListener(RESEARCH_PENDING_EVENT, onResolved);
    return () => window.removeEventListener(RESEARCH_PENDING_EVENT, onResolved);
  }, [detailState, list, registry, snapshot]);


  useEffect(() => {
    if (!query.wid) return;
  }, [pendingRecords, query.wid, registry]);

  async function loadPreferences() {
    if (!researchEnabled) return;
    try {
      const result = await readResearchPreferences("/api/research/preferences", {
        request: sameOriginRequest,
        signal: new AbortController().signal,
        budgetMs: 2500,
      });
      setPreferences(result);
      setPreferenceError(null);
    } catch {
      setPreferenceError("暂时无法读取关注配置");
    }
  }

  async function loadObjects() {
    if (!researchEnabled) return;
    try {
      const result = await readResearchObjects("/api/research/objects", {
        request: sameOriginRequest,
        signal: new AbortController().signal,
        budgetMs: 2500,
      });
      setObjects(result);
    } catch {
      setObjects({ items: [], next: null });
    }
  }

  useEffect(() => {
    if (!researchEnabled) return;
    if (screen === "preferences") {
      const timer = setTimeout(() => { void loadPreferences(); }, 0);
      return () => clearTimeout(timer);
    }
  }, [researchEnabled, screen]);

  useEffect(() => {
    if (!researchEnabled) return;
    if (query.wid) {
      const timer = setTimeout(() => { void loadObjects(); }, 0);
      return () => clearTimeout(timer);
    }
  }, [researchEnabled, query.wid]);

  function updateQuery(patch: Partial<ResearchQuery>) {
    setQuery((current) => {
      const next = { ...current, ...patch };
      if (typeof window !== "undefined") {
        const url = new URL(window.location.href);
        const params = new URLSearchParams();
        params.set("section", "research");
        if (next.view !== "brief") params.set("view", next.view);
        if (next.view === "linked" && next.oid) params.set("oid", next.oid);
        if (next.wid) params.set("wid", next.wid);
        if (next.vid) params.set("vid", next.vid);
        if (next.iid) params.set("iid", next.iid);
        url.search = params.toString();
        window.history.replaceState(null, "", url.toString());
      }
      return next;
    });
  }

  const detail = detailState.detail;

  function currentDraft() {
    if (!detail) return { step: 1, text: "", dirty: false };
    const step = draftMap[draftKey(detail.work.wid, detail.current.vid, 0)]?.step ?? initialStep(detail);
    const entry = draftMap[draftKey(detail.work.wid, detail.current.vid, step)];
    return { step, text: entry?.text ?? detail.reading.notes[step - 1]?.text ?? "", dirty: entry?.dirty ?? false };
  }

  function setDraftFor(step: number, text: string, dirty: boolean) {
    if (!detail) return;
    const key = draftKey(detail.work.wid, detail.current.vid, step);
    setDraftMap((current) => ({ ...current, [key]: { step, text, dirty } }));
  }

  function chooseStep(step: number) {
    if (!detail) return;
    const wid = detail.work.wid;
    const vid = detail.current.vid;
    const nextKey = draftKey(wid, vid, step);
    const savedText = detail.reading.notes[step - 1]?.text ?? "";
    if (!draftMap[nextKey] && savedText) {
      setDraftMap((current) => ({ ...current, [nextKey]: { step, text: savedText, dirty: false } }));
    }
    updateQuery({ wid, vid, iid: detail.card?.iid ?? null });
    setDraftMap((current) => ({ ...current, [draftKey(wid, vid, 0)]: { step, text: "", dirty: false } }));
  }

  function openWork(item: { wid: string; vid: string }) {
    lastScrollRef.current = typeof window !== "undefined" ? window.scrollY : 0;
    updateQuery({ wid: item.wid, vid: item.vid, iid: null });
  }

  function backToList() {
    updateQuery({ wid: null, vid: null, iid: null });
    if (typeof window !== "undefined") {
      requestAnimationFrame(() => window.scrollTo({ top: lastScrollRef.current }));
    }
  }

  async function runCommand(
    command: ResearchCommand,
    opts: { draft?: string; onSuccess?: (receipt: ResearchReceipt) => void; busyKey?: string } = {},
  ): Promise<boolean> {
    if (!writeEnabled) return false;
    const record = registry.reserve(command, opts.draft);
    if (!record) {
      toast.info("上一次修改仍在等待确认，请先核对结果");
      return false;
    }
    if (opts.busyKey) setBusyTarget(opts.busyKey);
    try {
      const result = await sendCommand(command);
      if (result.ok) {
        registry.resolve(command.operationId, result.receipt);
        opts.onSuccess?.(result.receipt);
        return true;
      }
      if (result.pending) {
        registry.markPending(command.operationId, opts.draft);
        toast.info("结果待确认，请核对原操作；不会自动重试");
        return false;
      }
      if (result.code === "REVISION_CONFLICT") {
        registry.markPending(command.operationId, opts.draft);
        toast.info("内容已更新，请核对后重试");
        detailState.refresh(null);
        list.reload();
        return false;
      }
      if (result.code === "OPERATION_CONFLICT") {
        registry.markPending(command.operationId, opts.draft);
        toast.error("操作编号冲突，请核对原操作");
        return false;
      }
      registry.release(command.operationId);
      toast.info(result.code === "NOT_FOUND" ? "目标不存在，请重新读取" : "操作未接受");
      return false;
    } finally {
      if (opts.busyKey) setBusyTarget(null);
    }
  }

  if (!researchEnabled) {
    return (
      <div className="farm-panel rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)] p-6 text-sm text-[var(--farm-muted)]" role="status">
        科研功能尚未启用。
      </div>
    );
  }

  if (screen === "preferences" && preferences) {
    return (
      <PreferencesEditor
        preferences={preferences}
        writeEnabled={writeEnabled}
        busy={pendingRecords.some((r) => r.command.target === "preferences" && r.phase !== "resolved")}
        onBack={() => setScreen("list")}
        onSave={async (config, revision) => {
          const command = replacePreferencesCommand(config, revision);
          return runCommand(command, {
            draft: JSON.stringify(config),
            onSuccess: (receipt) => {
              setPreferences({ revision: receipt.revision, config });
              toast.success("下期偏好已保存 · 本期不改");
            },
          });
        }}
      />
    );
  }

  const detailDraft = currentDraft();
  const linkedObjects = detail ? (objects?.items ?? []).filter((o) => detail.links.some((l) => l.oid === o.oid)) : [];

  return (
    <div>
      {screen === "list" && !query.wid && (
        <div className="mb-2 flex justify-end">
          <button
            type="button"
            onClick={() => {
              setScreen("preferences");
              void loadPreferences();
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
          writeEnabled={writeEnabled}
          busy={Boolean(busyTarget)}
          savingLabel={savingLabel}
          draft={detailDraft}
          libraryRevision={detail?.library.revision ?? 0}
          linkedObjects={linkedObjects}
          onBack={backToList}
          onRetry={() => detailState.refresh(null)}
          onMode={(mode) => {
            if (!detail) return;
            if (mode !== null && mode !== "deep" && shouldAskBeforeSwitch(
              { dirty: detailDraft.dirty, text: detailDraft.text },
              detail.reading.notes[detailDraft.step - 1]?.text ?? "",
            )) {
              const ok = window.confirm("当前有未保存的精读草稿，切换到轻读后仍会保留。继续？");
              if (!ok) return;
            }
            const command = modeCommand(detail.work.wid, mode, detail.library.revision);
            void runCommand(command, {
              busyKey: detail.work.wid,
              onSuccess: (receipt) => {
                detailState.setDetail(detail ? {
                  ...detail,
                  library: { ...detail.library, revision: receipt.revision, mode },
                } : detail);
                detailState.refresh(null);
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
                detailState.refresh(null);
                list.reload();
              },
            });
          }}
          onStep={(step) => chooseStep(step)}
          onText={(text) => setDraftFor(detailDraft.step, text, true)}
          onSavePause={() => {
            if (!detail) return;
            const command = pauseCheckpoint(
              detail.work.wid, detail.current.vid, detailDraft.step, detailDraft.text, "", detail.library.revision,
            );
            setSavingLabel("正在保存…");
            void runCommand(command, {
              busyKey: detail.work.wid,
              draft: detailDraft.text,
              onSuccess: () => {
                setDraftMap((current) => keepUnsentDrafts(
                  current, detail.work.wid, detail.current.vid,
                  [detailDraft, { step: draftMap[draftKey(detail.work.wid, detail.current.vid, detailDraft.step)]?.step ?? detailDraft.step, text: detailDraft.text }],
                  new Set([detailDraft.step]),
                ));
                setSavingLabel(null);
                detailState.refresh(null);
                list.reload();
                toast.success("已保存当前阶段");
              },
            });
            setTimeout(() => setSavingLabel(null), 1500);
          }}
          onSaveAndContinue={() => {
            if (!detail) return;
            const wid = detail.work.wid;
            const vid = detail.current.vid;
            const step = detailDraft.step;
            const first = pauseCheckpoint(wid, vid, step, detailDraft.text, "", detail.library.revision);
            const start = async () => {
              setSavingLabel("正在保存记录…");
              const ok = await runCommand(first, {
                busyKey: wid,
                draft: detailDraft.text,
                onSuccess: (receipt) => {
                  setDraftMap((current) => keepUnsentDrafts(
                    current, wid, vid, [{ step, text: detailDraft.text }], new Set([step]),
                  ));
                  detailState.setDetail(detail ? {
                    ...detail,
                    library: { ...detail.library, revision: receipt.revision },
                    reading: {
                      ...detail.reading,
                      stage: step,
                      notes: detail.reading.notes.map((n, i) => (i === step - 1 ? { text: detailDraft.text, locator: "" } : n)),
                    },
                  } : detail);
                },
              });
              if (!ok) {
                setSavingLabel(null);
                return;
              }
              const second = stageCommand(wid, vid, Math.min(6, step + 1), first.operationId === first.operationId ? detail.library.revision + 1 : detail.library.revision + 1);
              setSavingLabel("正在移动书签…");
              const moved = await runCommand(second, {
                busyKey: wid,
                onSuccess: () => {
                  chooseStep(Math.min(6, step + 1));
                  detailState.refresh(null);
                  list.reload();
                  toast.success("已保存并移动到下一阶段");
                },
              });
              if (!moved) {
                toast.info("记录已存，书签未移动；可在上方核对第二条命令");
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
              onSuccess: () => detailState.refresh(null),
            });
          }}
          onLightDone={(value) => {
            if (!detail) return;
            const command = readingBooleanCommand(detail.work.wid, "setLightDone", detail.current.vid, value, detail.library.revision);
            void runCommand(command, {
              busyKey: detail.work.wid,
              onSuccess: () => detailState.refresh(null),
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
                detailState.refresh(null);
                list.reload();
              },
            });
          }}
          onPreview={() => setPreviewOpen(true)}
          onOpenVersion={(vid) => { if (detail) updateQuery({ wid: detail.work.wid, vid, iid: null }); }}
          onLink={() => setLinkOpen(true)}
          onUnlink={(oid) => {
            if (!detail) return;
            const command = linkCommand(detail.work.wid, detail.current.vid, oid, false, detail.library.revision);
            void runCommand(command, {
              busyKey: detail.work.wid,
              onSuccess: () => {
                detailState.refresh(null);
                void loadObjects();
              },
            });
          }}
        />
      ) : (
        <BriefList
          page={list.page}
          view={query.view}
          status={list.status}
          error={list.error}
          stale={list.stale}
          refreshing={list.refreshing}
          writeEnabled={writeEnabled}
          busyTarget={busyTarget}
          onView={(view) => updateQuery({ view, oid: null })}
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
        onClose={() => setLinkOpen(false)}
        onLinkExisting={(oid) => {
          if (!detail) return;
          const command = linkCommand(detail.work.wid, detail.current.vid, oid, true, detail.library.revision);
          void runCommand(command, {
            busyKey: detail.work.wid,
            onSuccess: () => {
              setLinkOpen(false);
              detailState.refresh(null);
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
            if (!created) return;
            const current = registry.snapshot().find((r) => r.operationId === create.operationId);
            const targetRev = detail.library.revision;
            const linked = await runCommand(link(targetRev), {
              busyKey: detail.work.wid,
              onSuccess: () => {
                setLinkOpen(false);
                detailState.refresh(null);
                void loadObjects();
                toast.success("已关联");
              },
            });
            if (!linked && current?.phase !== "resolved") {
              toast.info("对象已创建，但关联尚未确认；可重试关联，不会重复创建对象");
            }
          })();
        }}
      />
      <ReadingPreviewDialog
        open={previewOpen}
        preview={detail ? previewReading(
          detail,
          { vid: detail.current.vid, mode: detailDraft.dirty ? "deep" : "light", step: detailDraft.step, text: detailDraft.text, dirty: detailDraft.dirty },
          detail.reading,
          objects?.items ?? [],
        ) : null}
        onClose={() => setPreviewOpen(false)}
      />
      {preferenceError && <p className="farm-alert-error mt-2 px-3 py-2 text-xs" role="alert">{preferenceError}</p>}
    </div>
  );
}
