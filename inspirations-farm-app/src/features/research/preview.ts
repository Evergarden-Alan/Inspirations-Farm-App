import type { ResearchDetail, ResearchGuideBlock, ResearchObject } from "@/lib/research-contract";
import { draftKey, stepTitle, type DraftMap } from "./reading-model";
import { modeLabelZh, reasonLabel } from "./research-labels";

export interface PreviewBlock {
  kind: string;
  text: string;
  refs: Array<{ vid: string; locator: string }>;
  status?: "saved" | "draft";
  step?: number;
}

export interface PreviewSection {
  key: "source" | "machine" | "personal" | "questions" | "next";
  title: string;
  items: PreviewBlock[];
  empty: string;
}

export interface ReadingPreview {
  title: string;
  version: string;
  level: string;
  status: string;
  edition: string;
  saved: boolean;
  draft: boolean;
  withdrawn: boolean;
  sections: PreviewSection[];
}

function visibleBlocks(detail: ResearchDetail, currentVid: string): PreviewBlock[] {
  const guide = detail.card?.guide;
  const blocks = guide?.blocks ?? [];
  return blocks
    .filter((b) => b.kind === "fact" || b.kind === "limit")
    .filter((b) => b.refs.length > 0 && b.refs.every((r) => r.vid === currentVid))
    .map((b: ResearchGuideBlock) => ({
      kind: b.kind,
      text: b.text,
      refs: b.refs.map((r) => ({ vid: r.vid, locator: r.locator })),
    }));
}

export function previewReading(
  detail: ResearchDetail,
  draft: { vid: string; mode: string; step: number; text: string; dirty: boolean } | null,
  reading: ResearchDetail["reading"],
  objects: ResearchObject[],
  drafts: DraftMap = {},
): ReadingPreview {
  const current = detail.current;
  const withdrawn = current.status === "withdrawn";
  const sourceBlocks = current.payload ? visibleBlocks(detail, current.vid) : [];
  const machineBlocks: PreviewBlock[] = [];
  if (detail.card && !withdrawn && current.payload) {
    machineBlocks.push({ kind: "explanation", text: `推荐理由：${reasonLabel(detail.card.reason)}；读法：${modeLabelZh(detail.card.mode)}`, refs: [] });
  }
  const personal: PreviewBlock[] = [];
  const wid = detail.work.wid;
  reading.notes.forEach((note, index) => {
    const step = index + 1;
    const locator = note.locator;
    const refs = locator ? [{ vid: current.vid, locator }] : [];
    const entry = drafts[draftKey(wid, current.vid, step)];
    const active = draft && draft.vid === current.vid && draft.step === step && draft.dirty ? draft : null;
    const draftText = (active ? active.text : entry?.text) ?? "";
    const hasDraft = Boolean((active || entry) && draftText !== note.text);
    if (note.text.trim() || (hasDraft && draftText.trim() !== note.text)) {
      if (note.text.trim()) {
        personal.push({ kind: "annotation", text: note.text, refs, status: "saved", step });
      }
    }
    if (hasDraft && draftText.trim()) {
      personal.push({ kind: "annotation", text: draftText, refs, status: "draft", step });
    } else if (hasDraft && !draftText.trim() && note.text.trim()) {
      personal.push({ kind: "annotation", text: "（草稿已清空，尚未保存）", refs, status: "draft", step });
    }
  });
  const questionMap = new Map<string, PreviewBlock>();
  for (const link of detail.links) {
    questionMap.set(link.oid, { kind: link.kind, text: link.label, refs: [] });
  }
  for (const obj of objects) {
    if (detail.links.some((l) => l.oid === obj.oid)) {
      questionMap.set(obj.oid, { kind: obj.kind, text: obj.label, refs: [] });
    }
  }
  const questions: PreviewBlock[] = [...questionMap.values()];
  const next: PreviewBlock[] = [];
  if (detail.current.payload?.abstract && current.level === "abstract") {
    next.push({ kind: "limit", text: "目前仅有摘要：全文细节请对照原站核验，系统不会补写未取得的材料。", refs: [] });
  }
  if (!withdrawn && detail.current.payload?.url) {
    next.push({ kind: "action", text: "按需要打开原站核对原文；打开链接不代表已读完全文。", refs: [] });
  }
  const currentVid = current.vid;
  const hasUnboundDraft = Object.keys(drafts).some(
    (key) => key.startsWith(`${wid}:${currentVid}:`) && drafts[key].dirty && key !== draftKey(wid, currentVid, 0),
  );
  const activeDraft = Boolean((draft && draft.dirty && draft.vid === currentVid) || hasUnboundDraft);
  return {
    title: current.payload?.title ?? (withdrawn ? "材料已撤回" : "材料暂不可展示"),
    version: current.edition,
    level: current.level,
    status: current.status,
    edition: current.edition,
    saved: detail.library.saved,
    draft: activeDraft,
    withdrawn,
    sections: [
      { key: "source", title: "来源与版本", items: sourceBlocks, empty: "尚无同版本可引用片段" },
      { key: "machine", title: "机器解释（非本人观点）", items: machineBlocks, empty: "无机器解读" },
      { key: "personal", title: "个人理解", items: personal, empty: withdrawn ? "已撤回，个人记录仍保留" : "尚未填写个人理解" },
      { key: "questions", title: "问题与关联", items: questions, empty: "尚未关联问题或主题" },
      { key: "next", title: "后续行动", items: next, empty: "暂无后续行动" },
    ],
  };
}

export function draftPreview(step: number): string {
  return stepTitle(step);
}
