"use client";

import type { ResearchDetail, ResearchObject } from "@/lib/research-contract";
import { EvidencePanel } from "./evidence-panel";
import { LightRead } from "./light-read";
import { StudyReader, type StudyDraftState } from "./study-reader";
import { modeLabel } from "./study-actions";
import { levelLabel, modeLabelZh, reasonLabel, typeLabel } from "./research-labels";

export function WorkDetail({
  detail,
  status,
  errorCode,
  writeEnabled,
  busy,
  savingLabel,
  draft,
  libraryRevision,
  linkedObjects,
  viewMode,
  conflict,
  onBack,
  onRetry,
  onMode,
  onRememberMode,
  onResetMode,
  onFlags,
  onStep,
  onText,
  onSaveAndContinue,
  onSavePause,
  onOriginal,
  onLightDone,
  onFinished,
  onPreview,
  onOpenVersion,
  onLink,
  onUnlink,
}: {
  detail: ResearchDetail | null;
  status: string;
  errorCode: string | null;
  writeEnabled: boolean;
  busy: boolean;
  savingLabel: string | null;
  draft: StudyDraftState;
  libraryRevision: number;
  linkedObjects: ResearchObject[];
  viewMode: "deep" | "light" | null;
  conflict: { localText: string; serverText: string; onRetry: () => void; onTakeServer: () => void } | null;
  onBack: () => void;
  onRetry: () => void;
  onMode: (mode: "deep" | "light") => void;
  onRememberMode: () => void;
  onResetMode: () => void;
  onFlags: (key: "saved" | "later") => void;
  onStep: (step: number) => void;
  onText: (text: string) => void;
  onSaveAndContinue: () => void;
  onSavePause: () => void;
  onOriginal: (value: boolean) => void;
  onLightDone: (value: boolean) => void;
  onFinished: (value: boolean) => void;
  onPreview: () => void;
  onOpenVersion: (vid: string) => void;
  onLink: () => void;
  onUnlink: (oid: string) => void;
}) {
  if (status === "loading" && !detail) {
    return <p className="py-8 text-center text-sm text-[var(--farm-muted)]">正在读取材料…</p>;
  }
  if (!detail) {
    return (
      <div className="rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)] p-6 text-sm text-[var(--farm-muted)]">
        <p>{errorCode === "NOT_FOUND" ? "未找到这项材料，可能已更新或不可展示。" : "暂时无法读取这项材料；你的草稿仍保留在当前页面。"}</p>
        <div className="mt-2 flex flex-wrap gap-3 text-xs">
          <button type="button" onClick={onBack} className="min-h-11 underline">← 返回列表</button>
          <button type="button" onClick={onRetry} className="min-h-11 underline">重新读取</button>
        </div>
      </div>
    );
  }
  const payload = detail.current.payload;
  const isNews = payload?.type === "news";
  const savedMode = detail.library.mode ?? detail.card?.mode ?? "light";
  const mode = isNews ? "news" : (viewMode ?? savedMode);
  const card = detail.card;
  const withdrawn = detail.current.status === "withdrawn";
  const otherVersions = detail.versions.filter((v) => v.vid !== detail.current.vid);
  return (
    <section className="space-y-3" aria-label="材料详情" data-research-detail={detail.work.wid}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={onBack} className="min-h-11 text-sm text-[var(--farm-green)] underline">
          ← 返回简报
        </button>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            aria-pressed={detail.library.saved}
            disabled={!writeEnabled || busy || withdrawn}
            onClick={() => onFlags("saved")}
            className="min-h-11 rounded-xl border border-[var(--farm-line)] px-3 text-xs aria-pressed:bg-[var(--farm-green)] aria-pressed:text-[var(--primary-foreground)] disabled:opacity-50"
          >
            {detail.library.saved ? "已收藏" : "收藏"}
          </button>
          <button
            type="button"
            aria-pressed={detail.library.later}
            disabled={!writeEnabled || busy || withdrawn}
            onClick={() => onFlags("later")}
            className="min-h-11 rounded-xl border border-[var(--farm-line)] px-3 text-xs aria-pressed:bg-[var(--farm-green)] aria-pressed:text-[var(--primary-foreground)] disabled:opacity-50"
          >
            {detail.library.later ? "已稍后读" : "稍后读"}
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="rounded-md bg-[var(--farm-green-soft)] px-2 py-0.5 font-semibold text-[var(--farm-green)]">
          {modeLabel(mode)}
        </span>
        <span className="text-[var(--farm-muted)]">
          {typeLabel(payload?.type ?? detail.work.kind)} · {levelLabel(detail.current.level)} · {detail.current.edition}
        </span>
        {withdrawn && (
          <span className="rounded-md bg-[var(--farm-warning-bg)] px-2 py-0.5 text-[var(--farm-warning)]">已撤回或不可展示</span>
        )}
      </div>
      <h1 className="farm-display text-2xl font-semibold text-[var(--farm-ink)]">
        {payload?.title ?? (withdrawn ? "材料已撤回" : "材料暂不可展示")}
      </h1>
      {conflict && (
        <section role="alert" className="space-y-2 rounded-xl border border-[var(--farm-warning-line)] bg-[var(--farm-warning-bg)] px-3 py-2 text-xs text-[var(--farm-warning)]">
          <p>内容已更新，保存被拒绝；你的本地草稿仍保留，核对后再决定是否覆盖。</p>
          <p>远端最新记录：{conflict.serverText || "（空）"}</p>
          <p>本地未保存：{conflict.localText || "（空）"}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={conflict.onTakeServer} className="min-h-9 underline">采用远端内容</button>
            <button type="button" disabled={!writeEnabled || busy} onClick={conflict.onRetry} className="min-h-9 underline disabled:opacity-50">用本地内容重新保存</button>
          </div>
        </section>
      )}
      {card && (
        <p className="text-xs text-[var(--farm-muted)]">
          推荐理由：{reasonLabel(card.reason)} · 本期读法：{modeLabelZh(card.mode)}
        </p>
      )}
      {otherVersions.length > 0 && (
        <details className="rounded-xl border border-[var(--farm-line)] bg-[var(--farm-paper)] p-3 text-xs">
          <summary className="min-h-9 cursor-pointer text-[var(--farm-green)]">查看版本与出版记录（{detail.versions.length}）</summary>
          <ul className="mt-2 space-y-1">
            {detail.versions.map((version) => (
              <li key={version.vid} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {version.edition} · {levelLabel(version.level)} · {version.status === "withdrawn" ? "已撤回" : version.status === "check" ? "待核对" : "正常"}
                  {version.vid === detail.current.vid ? " · 当前" : ""}
                </span>
                {version.vid !== detail.current.vid && (
                  <button type="button" onClick={() => onOpenVersion(version.vid)} className="min-h-9 underline">
                    查看此版本
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {!isNews && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex gap-1 rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)] p-1" role="group" aria-label="阅读方式">
            {(["deep", "light"] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={mode === value}
                disabled={busy || withdrawn}
                onClick={() => onMode(value)}
                className="min-h-11 rounded-xl px-4 text-sm text-[var(--farm-ink)] aria-pressed:bg-[var(--farm-green-soft)] aria-pressed:font-semibold aria-pressed:text-[var(--farm-green)] disabled:opacity-50"
              >
                {modeLabel(value)}
              </button>
            ))}
          </div>
          {viewMode !== null && viewMode !== savedMode && (
            <span className="text-xs text-[var(--farm-muted)]">
              临时查看（不写入）·{" "}
              <button
                type="button"
                disabled={!writeEnabled || busy}
                onClick={onRememberMode}
                className="min-h-9 underline disabled:opacity-50"
              >
                仅此篇记住读法
              </button>
            </span>
          )}
          {detail.library.mode ? (
            <span className="text-xs text-[var(--farm-muted)]">
              仅本篇覆盖 ·{" "}
              <button
                type="button"
                disabled={!writeEnabled || busy}
                onClick={onResetMode}
                className="min-h-9 underline disabled:opacity-50"
              >
                恢复默认
              </button>
            </span>
          ) : (
            viewMode === null && <span className="text-xs text-[var(--farm-muted)]">本期读法 · 单篇可切换</span>
          )}
        </div>
      )}

      {!writeEnabled && (
        <p className="rounded-xl border border-[var(--farm-warning-line)] bg-[var(--farm-warning-bg)] px-3 py-2 text-xs text-[var(--farm-warning)]">
          当前为只读模式：可以查看材料、临时切换读法与核对结果，不能保存个人记录。
        </p>
      )}

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="space-y-3">
          {isNews ? (
            <LightRead
              detail={detail} reading={detail.reading} writeEnabled={writeEnabled} busy={busy}
              onMode={onMode} onLightDone={onLightDone} onPreview={onPreview}
            />
          ) : mode === "deep" ? (
            <StudyReader
              detail={detail} reading={detail.reading} draft={draft} writeEnabled={writeEnabled} busy={busy}
              savingLabel={savingLabel}
              onStep={onStep} onText={onText} onSaveAndContinue={onSaveAndContinue} onSavePause={onSavePause}
              onOriginal={onOriginal} onFinished={onFinished} onPreview={onPreview}
            />
          ) : (
            <LightRead
              detail={detail} reading={detail.reading} writeEnabled={writeEnabled} busy={busy}
              onMode={onMode} onLightDone={onLightDone} onPreview={onPreview}
            />
          )}
          <EvidencePanel detail={detail} />
        </div>
        <aside className="space-y-3">
          <section className="rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)] p-4">
            <h2 className="farm-display text-base font-semibold text-[var(--farm-ink)]">把它放在哪里？</h2>
            {linkedObjects.length === 0 ? (
              <p className="mt-1 text-xs text-[var(--farm-muted)]">不关联也能直接阅读。</p>
            ) : (
              <ul className="mt-2 space-y-1">
                {linkedObjects.map((obj) => (
                  <li key={obj.oid} className="flex items-center justify-between gap-2 text-xs">
                    <span>{obj.kind === "question" ? "问题" : "主题"}：{obj.label}</span>
                    <button
                      type="button"
                      disabled={!writeEnabled || busy}
                      onClick={() => onUnlink(obj.oid)}
                      className="min-h-9 underline disabled:opacity-50"
                    >
                      解除
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <button
              type="button"
              disabled={!writeEnabled || busy}
              onClick={onLink}
              className="mt-2 min-h-11 text-sm text-[var(--farm-green)] underline disabled:opacity-50"
            >
              ＋ 关联主题或问题
            </button>
            <p className="mt-1 text-[11px] text-[var(--farm-muted)]">
              关联只建立关系，不订阅、不启动检索，也不改变推荐偏好。当前用户态修订：{libraryRevision}
            </p>
          </section>
          <button
            type="button"
            onClick={onPreview}
            className="min-h-11 w-full rounded-xl border border-[var(--farm-line)] bg-[var(--farm-paper)] px-4 text-sm text-[var(--farm-ink)]"
          >
            阅读笔记预览
          </button>
        </aside>
      </div>
    </section>
  );
}
