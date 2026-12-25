"use client";

import { useMemo, useState } from "react";
import type { ResearchPreferences } from "@/lib/research-contract";
import {
  localMatchPreview,
  toDraft,
  validateDraft,
  type PreferencesDraft,
} from "./preferences-model";

const NEW_ID = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : "00000000-0000-4000-8000-000000000000");

export function PreferencesEditor({
  preferences,
  writeEnabled,
  busy,
  onSave,
  onBack,
}: {
  preferences: ResearchPreferences;
  writeEnabled: boolean;
  busy: boolean;
  onSave: (config: ResearchPreferences["config"], revision: number) => Promise<boolean>;
  onBack: () => void;
}) {
  const initial = useMemo(() => toDraft(preferences.config), [preferences]);
  const [draft, setDraft] = useState<PreferencesDraft>(initial);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const sample = { title: "Working Memory and Proof Search", abstract: "Synthetic abstract." };
  const hits = localMatchPreview(draft, sample);

  function patchInterest(index: number, patch: Partial<PreferencesDraft["interests"][number]>) {
    setDraft((current) => ({
      ...current,
      interests: current.interests.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    }));
    setSaved(false);
  }

  async function save() {
    const validated = validateDraft(draft);
    if (!validated.ok) {
      setError(validated.error);
      return;
    }
    setError(null);
    const ok = await onSave(validated.config, preferences.revision);
    if (ok) {
      setSaved(true);
    } else {
      setError("保存未确认；请核对未决操作，不会自动重试。");
    }
  }

  return (
    <div className="space-y-3">
      <button type="button" onClick={onBack} className="min-h-11 text-sm text-[var(--farm-green)] underline">← 取消并返回</button>
      <div>
        <h1 className="farm-display text-2xl font-semibold text-[var(--farm-ink)]">我的关注</h1>
        <p className="mt-1 text-sm text-[var(--farm-muted)]">优先级决定多常看到，读法决定打开后怎么读。修改从下期起生效，不重排本期。</p>
      </div>
      <section className="rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)] p-4">
        <h2 className="farm-display text-lg font-semibold text-[var(--farm-ink)]">方向与问题</h2>
        <div className="mt-2 space-y-3">
          {draft.interests.map((interest, index) => (
            <div key={interest.id} className="grid gap-2 border-b border-[var(--farm-line)] pb-3 sm:grid-cols-[minmax(0,1fr)_7rem_7rem_auto] sm:items-end">
              <label className="block text-xs text-[var(--farm-muted)]">
                方向或问题
                <input
                  aria-label={`方向 ${index + 1}`}
                  value={interest.label}
                  maxLength={80}
                  disabled={!writeEnabled}
                  onChange={(event) => patchInterest(index, { label: event.target.value })}
                  className="farm-input mt-1 h-11 w-full rounded-xl px-3 text-sm"
                />
              </label>
              <label className="block text-xs text-[var(--farm-muted)]">
                匹配词（顿号分隔）
                <input
                  aria-label={`匹配词 ${index + 1}`}
                  value={interest.terms}
                  disabled={!writeEnabled}
                  onChange={(event) => patchInterest(index, { terms: event.target.value })}
                  className="farm-input mt-1 h-11 w-full rounded-xl px-3 text-sm"
                />
              </label>
              <label className="block text-xs text-[var(--farm-muted)]">
                优先级
                <select
                  aria-label={`优先级 ${index + 1}`}
                  value={interest.priority}
                  disabled={!writeEnabled}
                  onChange={(event) => patchInterest(index, { priority: event.target.value as "1" | "2" | "3" })}
                  className="farm-input mt-1 h-11 w-full rounded-xl px-2 text-sm"
                >
                  <option value="3">重点</option>
                  <option value="2">常规</option>
                  <option value="1">偶尔</option>
                </select>
              </label>
              <div className="flex gap-1">
                <label className="block text-xs text-[var(--farm-muted)]">
                  读法
                  <select
                    aria-label={`读法 ${index + 1}`}
                    value={interest.mode}
                    disabled={!writeEnabled}
                    onChange={(event) => patchInterest(index, { mode: event.target.value as "deep" | "light" })}
                    className="farm-input mt-1 h-11 w-full rounded-xl px-2 text-sm"
                  >
                    <option value="deep">研究精读</option>
                    <option value="light">视野轻读</option>
                  </select>
                </label>
                <button
                  type="button"
                  disabled={!writeEnabled}
                  onClick={() => setDraft((c) => ({ ...c, interests: c.interests.filter((_, i) => i !== index) }))}
                  className="mt-5 min-h-11 rounded-xl border border-[var(--farm-line)] px-3 text-xs disabled:opacity-50"
                >
                  移除
                </button>
              </div>
              <label className="flex min-h-11 items-center gap-2 text-xs text-[var(--farm-muted)] sm:col-span-4">
                <input
                  type="checkbox"
                  checked={interest.paused}
                  disabled={!writeEnabled}
                  onChange={(event) => patchInterest(index, { paused: event.target.checked })}
                />
                暂停（不作为推荐依据，不删除收藏）
              </label>
            </div>
          ))}
        </div>
        <button
          type="button"
          disabled={!writeEnabled}
          onClick={() =>
            setDraft((c) => ({
              ...c,
              interests: [...c.interests, { id: NEW_ID(), label: "", terms: "", priority: "2", mode: "light", paused: false }],
            }))
          }
          className="mt-3 min-h-11 rounded-xl border border-[var(--farm-line)] px-3 text-sm disabled:opacity-50"
        >
          ＋ 添加领域或科学问题
        </button>
      </section>

      <section className="rounded-2xl border border-[var(--farm-line)] bg-[var(--farm-paper)] p-4">
        <h2 className="farm-display text-lg font-semibold text-[var(--farm-ink)]">选题比例</h2>
        <p className="mt-1 text-xs text-[var(--farm-muted)]">是偏好，不是每日配额。三个数字为非负整数且合计 100%。</p>
        {Number(draft.mix[0]) === 0 && draft.interests.length > 0 && (
          <p className="mt-2 rounded-xl border border-[var(--farm-warning-line)] bg-[var(--farm-warning-bg)] px-3 py-2 text-xs text-[var(--farm-warning)]" role="status">
            当前未启用「明确关注」比例：关注项只在资料库匹配，不进入直接推荐。如需直接推荐，请把第一项设为大于 0，三项合计 100。
          </p>
        )}
        <div className="mt-2 grid gap-2 sm:grid-cols-3">
          {[
            ["明确关注", 0],
            ["可能需要", 1],
            ["视野拓展", 2],
          ].map(([label, index]) => (
            <label key={String(index)} className="block text-xs text-[var(--farm-muted)]">
              {label} %
              <input
                type="number"
                min={0}
                max={100}
                value={draft.mix[index as number]}
                disabled={!writeEnabled}
                onChange={(event) =>
                  setDraft((c) => {
                    const mix = [...c.mix] as [string, string, string];
                    mix[index as number] = event.target.value;
                    return { ...c, mix };
                  })
                }
                className="farm-input mt-1 h-11 w-full rounded-xl px-3 text-sm"
              />
            </label>
          ))}
        </div>
        <label className="mt-2 block text-xs text-[var(--farm-muted)]">
          每期条数（1–30）
          <input
            type="number"
            min={1}
            max={30}
            value={draft.limit}
            disabled={!writeEnabled}
            onChange={(event) => setDraft((c) => ({ ...c, limit: event.target.value }))}
            className="farm-input mt-1 h-11 w-32 rounded-xl px-3 text-sm"
          />
        </label>
        <p className="mt-2 rounded-xl bg-[var(--farm-green-soft)] px-3 py-2 text-xs text-[var(--farm-text)]">
          本地匹配预览（未映射的公开查询）：命中 {hits.length ? hits.join("、") : "无"}。暂停项不参与推荐理由。
        </p>
        <p className="mt-1 text-xs text-[var(--farm-muted)]">设置只影响推荐，不启动调研、采集或模型调用。</p>
        {error && <p className="farm-alert-error mt-2 px-3 py-2 text-xs" role="alert">{error}</p>}
        {saved && <p className="mt-2 text-xs text-[var(--farm-green)]" role="status">下期偏好已保存 · 本期不改</p>}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <button type="button" onClick={onBack} className="min-h-11 px-3 text-sm underline">放弃修改</button>
          <button
            type="button"
            disabled={!writeEnabled || busy}
            onClick={() => void save()}
            className="farm-primary-button min-h-11 rounded-xl px-4 text-sm font-semibold disabled:opacity-50"
          >
            保存下期偏好
          </button>
        </div>
      </section>
    </div>
  );
}
