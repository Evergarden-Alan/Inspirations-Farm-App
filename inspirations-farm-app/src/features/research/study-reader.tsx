"use client";

import { stagePrompt, stepTitle } from "./reading-model";
import type { ResearchDetail } from "@/lib/research-contract";

export interface StudyDraftState {
  step: number;
  text: string;
  dirty: boolean;
}

export function StudyReader({
  detail,
  reading,
  draft,
  writeEnabled,
  busy,
  onStep,
  onText,
  onSaveAndContinue,
  onSavePause,
  onOriginal,
  onFinished,
  onPreview,
  savingLabel,
}: {
  detail: ResearchDetail;
  reading: ResearchDetail["reading"];
  draft: StudyDraftState;
  writeEnabled: boolean;
  busy: boolean;
  onStep: (step: number) => void;
  onText: (text: string) => void;
  onSaveAndContinue: () => void;
  onSavePause: () => void;
  onOriginal: (value: boolean) => void;
  onFinished: (value: boolean) => void;
  onPreview: () => void;
  savingLabel: string | null;
}) {
  const step = draft.step;
  const savedNote = reading.notes[step - 1]?.text ?? "";
  const finished = reading.finished;
  const original = reading.original;
  const guide = detail.card?.guide;
  const factBlocks = (guide?.blocks ?? []).filter((b) => b.kind === "fact" || b.kind === "limit");
  return (
    <section className="space-y-3 rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)] p-4">
      {finished ? (
        <div className="space-y-3">
          <h2 className="farm-display text-xl font-semibold text-[var(--farm-ink)]">本轮精读已结束</h2>
          <p className="text-sm text-[var(--farm-text)]">本人已确认读过本版原文。记录仍在，可重新打开后修改。</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={onPreview} className="farm-primary-button min-h-11 rounded-xl px-4 text-sm font-semibold">
              预览笔记
            </button>
            <button
              type="button"
              disabled={!writeEnabled || busy}
              onClick={() => onFinished(false)}
              className="min-h-11 rounded-xl border border-[var(--farm-line)] px-4 text-sm disabled:opacity-50"
            >
              重新打开精读
            </button>
          </div>
        </div>
      ) : (
        <>
          <p className="text-xs text-[var(--farm-muted)]">精读书签 · {step} / 6，可跳转，不计分</p>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="精读阶段">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <button
                key={n}
                type="button"
                aria-pressed={step === n}
                onClick={() => onStep(n)}
                className="min-h-11 rounded-xl border border-[var(--farm-line)] px-2.5 text-xs text-[var(--farm-ink)] aria-pressed:bg-[var(--farm-green-soft)] aria-pressed:font-semibold aria-pressed:text-[var(--farm-green)]"
              >
                {n} {stepTitle(n)}
              </button>
            ))}
          </div>
          <div>
            <p className="farm-kicker">阶段 {step}</p>
            <h2 className="farm-display text-lg font-semibold text-[var(--farm-ink)]">{stagePrompt(step)}</h2>
          </div>
          {detail.current.level === "citation" && (
            <p className="rounded-xl border border-[var(--farm-info-line)] bg-[var(--farm-info-bg)] px-3 py-2 text-xs text-[var(--farm-info)]">
              仅有题录：可先记下问题，不能从标题推断结果。
            </p>
          )}
          {step <= 3 && factBlocks.length > 0 && !finished && (
            <div className="space-y-1 rounded-xl bg-[var(--farm-paper-deep)] px-3 py-2">
              {factBlocks.map((block, i) => (
                <p key={i} className="text-sm text-[var(--farm-text)]">{block.text}</p>
              ))}
            </div>
          )}
          <label className="block text-xs text-[var(--farm-muted)]">
            我的记录 · {stepTitle(step)}
            <textarea
              value={draft.text}
              maxLength={2000}
              disabled={finished}
              onChange={(event) => onText(event.target.value)}
              placeholder="写下一句话，或留空继续…"
              className="farm-input mt-1 min-h-[7rem] w-full rounded-xl p-3 text-sm"
              onCompositionStart={() => undefined}
            />
          </label>
          {draft.text !== savedNote && draft.text.trim() !== "" && (
            <p className="text-xs text-[var(--farm-warning)]">有未保存草稿（仅保留在当前会话，不会自动保存或丢失）。</p>
          )}
          {savingLabel && <p className="text-xs text-[var(--farm-info)]" role="status">{savingLabel}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!writeEnabled || busy}
              onClick={onSavePause}
              className="min-h-11 rounded-xl border border-[var(--farm-line)] px-4 text-sm disabled:opacity-50"
            >
              下次继续
            </button>
            {step < 6 ? (
              <button
                type="button"
                disabled={!writeEnabled || busy}
                onClick={onSaveAndContinue}
                className="farm-primary-button min-h-11 rounded-xl px-4 text-sm font-semibold disabled:opacity-50"
              >
                保存并继续 · {stepTitle(step + 1)} →
              </button>
            ) : (
              <button
                type="button"
                onClick={onPreview}
                className="farm-primary-button min-h-11 rounded-xl px-4 text-sm font-semibold"
              >
                预览笔记 →
              </button>
            )}
          </div>
          {step === 6 && (
            <div className="space-y-2 rounded-xl border border-[var(--farm-line)] p-3">
              <button
                type="button"
                disabled={!writeEnabled || busy}
                aria-pressed={original}
                onClick={() => onOriginal(!original)}
                className="min-h-11 rounded-xl border border-[var(--farm-line)] px-4 text-sm aria-pressed:bg-[var(--farm-green-soft)] disabled:opacity-50"
              >
                {original ? "已自报读过本版原文" : "我已读过本版原文"}
              </button>
              {original && (
                <button
                  type="button"
                  disabled={!writeEnabled || busy}
                  onClick={() => onFinished(true)}
                  className="min-h-11 rounded-xl border border-[var(--farm-line)] px-4 text-sm disabled:opacity-50"
                >
                  确认结束本轮精读
                </button>
              )}
              <p className="text-xs text-[var(--farm-muted)]">
                打开链接不等于读完。个人自报不改变材料等级，也不提升模型能看到的证据。
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
