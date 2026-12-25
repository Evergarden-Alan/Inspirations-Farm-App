export type Track = "deep" | "light";

export type Draft = {
  vid: string;
  mode: Track;
  step: number;
  text: string;
  dirty: boolean;
};

export type DraftEntry = {
  step: number;
  text: string;
  dirty: boolean;
  originalText?: string;
  baseRevision?: number;
  stale?: boolean;
  remoteText?: string;
};

export type DraftMap = Record<string, DraftEntry>;

export function draftKey(wid: string, vid: string, step: number): string {
  return `${wid}:${vid}:${step}`;
}

export function switchTrack(draft: Draft, mode: Track): Draft {
  return { ...draft, mode };
}

export function mayFinish(stage: number, original: boolean, finished: boolean): boolean {
  return stage === 6 && original && !finished;
}

export function canEditReading(finished: boolean): boolean {
  return !finished;
}

export function effectiveMode(input: {
  type: string | null;
  libraryMode: "deep" | "light" | null;
  frozenMode: "deep" | "light" | "news" | null;
}): "deep" | "light" | "news" {
  if (input.type === "news") return "news";
  if (input.libraryMode) return input.libraryMode;
  if (input.frozenMode === "deep" || input.frozenMode === "light") return input.frozenMode;
  return "light";
}

export function canSaveDeep(input: { draft: Draft; saving: boolean }): boolean {
  return !input.saving && input.draft.mode === "deep";
}

export function isDirtyEntry(entry: DraftEntry | undefined, savedText: string): boolean {
  if (!entry) return false;
  return entry.dirty && entry.text !== savedText;
}

export function putDraft(
  previous: DraftMap,
  wid: string,
  vid: string,
  step: number,
  text: string,
  originalText: string,
  baseRevision: number,
  submittedText?: string,
): DraftMap {
  const key = draftKey(wid, vid, step);
  const next = { ...previous };
  const existing = previous[key];
  // Returning to the currently saved text clears the draft only when no save of
  // an earlier snapshot is in flight. While a save is pending, clearing or
  // reverting is a newer edit that must survive the receipt.
  if (text === originalText && (submittedText === undefined || text === submittedText)) {
    delete next[key];
    return next;
  }
  next[key] = {
    step,
    text,
    dirty: true,
    originalText: existing?.originalText ?? originalText,
    baseRevision: existing?.baseRevision ?? baseRevision,
    ...(existing?.stale ? { stale: true, remoteText: existing.remoteText } : {}),
  };
  return next;
}

export function draftMatchesRemote(
  map: DraftMap,
  wid: string,
  vid: string,
  step: number,
  remoteText: string,
): boolean {
  const entry = map[draftKey(wid, vid, step)];
  if (!entry) return true;
  return (entry.originalText ?? "") === remoteText;
}

export function isStaleDraft(entry: DraftEntry | undefined, remoteText: string): boolean {
  if (!entry || !entry.dirty) return false;
  return (entry.originalText ?? "") !== remoteText;
}

export function markStaleIfDiverged(
  previous: DraftMap,
  wid: string,
  vid: string,
  step: number,
  remoteText: string,
  latestRevision: number,
): DraftMap {
  const key = draftKey(wid, vid, step);
  const entry = previous[key];
  if (!entry || !entry.dirty) return previous;
  if ((entry.originalText ?? "") === remoteText) {
    if (!entry.stale && entry.remoteText === undefined) return previous;
    const cleaned: DraftEntry = { ...entry, baseRevision: latestRevision };
    delete cleaned.stale;
    delete cleaned.remoteText;
    return { ...previous, [key]: cleaned };
  }
  if (entry.stale && entry.remoteText === remoteText && entry.baseRevision === latestRevision) return previous;
  return {
    ...previous,
    [key]: { ...entry, stale: true, remoteText, baseRevision: latestRevision },
  };
}

export function canSubmitWithoutChoice(entry: DraftEntry | undefined, remoteText: string): boolean {
  if (!entry) return true;
  if (entry.stale) return false;
  if (entry.originalText !== undefined && entry.originalText !== remoteText) return false;
  return true;
}

export function chooseLocalDraft(
  entry: DraftEntry,
  remoteText: string,
  latestRevision: number,
): DraftEntry {
  return {
    ...entry,
    stale: false,
    remoteText: undefined,
    originalText: remoteText,
    baseRevision: latestRevision,
    dirty: entry.text !== remoteText,
  };
}

/** Reconcile the draft after a confirmed save; newer edits (including empty text) survive. */
export function reconcileAfterSave(
  entry: DraftEntry | undefined,
  submittedText: string,
  newRevision: number,
  _previousOriginal: string,
): DraftEntry | undefined {
  void _previousOriginal;
  if (!entry) return undefined;
  if (entry.text === submittedText) return undefined;
  return {
    step: entry.step,
    text: entry.text,
    dirty: true,
    originalText: submittedText,
    baseRevision: newRevision,
  };
}

export function hasDirtyDrafts(map: DraftMap): boolean {
  return Object.values(map).some((entry) => entry.dirty);
}

export function hasOpenDraft(map: DraftMap, wid: string, vid: string, step: number): boolean {
  return Boolean(map[draftKey(wid, vid, step)]?.dirty);
}

/** A confirmed save only retires the exact text that was submitted; newer edits stay dirty. */
export function reconcileSavedDraft(
  entry: DraftEntry | undefined,
  submittedText: string,
  newRevision: number,
): DraftEntry | undefined {
  if (!entry) return undefined;
  if (entry.text === submittedText) return undefined;
  return {
    ...entry,
    dirty: entry.text !== submittedText,
    originalText: submittedText,
    baseRevision: newRevision,
  };
}

/** Reconcile every stored step against the server notes that were just confirmed. */
export function pruneSavedDrafts(
  previous: DraftMap,
  wid: string,
  vid: string,
  notes: ReadonlyArray<{ text: string }>,
): DraftMap {
  let changed = false;
  const next = { ...previous };
  for (let index = 0; index < notes.length; index++) {
    const key = draftKey(wid, vid, index + 1);
    const entry = next[key];
    if (entry && entry.text === notes[index].text) {
      delete next[key];
      changed = true;
    }
  }
  return changed ? next : previous;
}

export function keepUnsentDrafts(previous: DraftMap, wid: string, vid: string, drafts: Array<{ step: number; text: string }>, savedSteps: Set<number>): DraftMap {
  const next = { ...previous };
  for (const item of drafts) {
    const key = draftKey(wid, vid, item.step);
    if (savedSteps.has(item.step) || !item.text.trim()) {
      delete next[key];
    } else {
      next[key] = { step: item.step, text: item.text, dirty: true };
    }
  }
  return next;
}

export function stepTitle(step: number): string {
  const titles = ["问题", "方法", "结果", "质疑", "复述", "留档"];
  return titles[Math.max(0, Math.min(5, step - 1))] ?? "问题";
}

export function stagePrompt(step: number): string {
  const prompts = [
    "它在解决什么？我为什么读？",
    "看原文设计，找到对照和假设",
    "找出支持主张的具体结果",
    "哪些解释没被排除？",
    "用自己的话讲清结论和边界",
    "回看版本、问题、证据与判断",
  ];
  return prompts[Math.max(0, Math.min(5, step - 1))] ?? prompts[0];
}

export function stageLimit() {
  return 6;
}
