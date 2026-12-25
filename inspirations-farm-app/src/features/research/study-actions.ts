import type { ResearchDetail } from "@/lib/research-contract";

export function canStartDeep(detail: ResearchDetail): boolean {
  return detail.work.kind === "paper" && detail.current.payload?.type !== "news";
}

export function initialStep(detail: ResearchDetail): number {
  const stage = detail.reading.stage;
  return stage >= 1 && stage <= 6 ? stage : 1;
}

export function shouldAskBeforeSwitch(draft: { dirty: boolean; text: string } | null, savedText: string): boolean {
  return Boolean(draft && draft.dirty && draft.text.trim() !== "" && draft.text !== savedText);
}

export function modeLabel(mode: "deep" | "light" | "news"): string {
  return mode === "deep" ? "研究精读" : mode === "light" ? "视野轻读" : "机构资讯";
}
