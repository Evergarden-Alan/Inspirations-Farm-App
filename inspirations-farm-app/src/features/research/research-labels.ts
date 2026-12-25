import type { ResearchGuideBlock, ResearchLatest, ResearchReason } from "@/lib/research-contract";

const TYPE_LABEL: Record<string, string> = {
  preprint: "预印本",
  conference: "会议论文",
  journal: "期刊论文",
  review: "综述",
  news: "机构资讯",
  other: "其他材料",
};

const LEVEL_TEXT: Record<string, string> = {
  citation: "仅题录",
  abstract: "摘要",
  full: "全文依据",
};

const REASON_TEXT: Record<string, string> = {
  direct: "命中关注",
  bridge: "方法关联",
  explore: "视野拓展",
};

const MODE_TEXT: Record<string, string> = {
  deep: "研究精读",
  light: "视野轻读",
  news: "机构资讯",
};

const SOURCE_LABEL: Record<string, string> = {
  arxiv: "arXiv",
  crossref: "Crossref",
  "mit-news": "MIT News",
  pubmed: "PubMed",
};

const STATUS_TEXT: Record<string, string> = {
  ok: "完成",
  partial: "部分完成",
  failed: "未完成",
};

export function typeLabel(value: string): string {
  return TYPE_LABEL[value] ?? "其他材料";
}

export function levelLabel(value: string): string {
  return LEVEL_TEXT[value] ?? value;
}

export function reviewLabel(value: string): string {
  return value === "verified" ? "已核实" : "未核实";
}

export function reasonLabel(value: string | null | undefined): string {
  if (!value) return "未推荐";
  return REASON_TEXT[value] ?? "其他关联";
}

export function modeLabelZh(value: string): string {
  return MODE_TEXT[value] ?? value;
}

export function sourceName(value: string): string {
  return SOURCE_LABEL[value] ?? value;
}

export function statusLabel(value: string): string {
  return STATUS_TEXT[value] ?? value;
}

export function localizedLabel(value: string): string {
  return TYPE_LABEL[value] ?? LEVEL_TEXT[value] ?? REASON_TEXT[value] ?? MODE_TEXT[value] ?? STATUS_TEXT[value] ?? value;
}

export interface SourceSummary {
  batches: number;
  distinctSources: number;
  completed: number;
  distinctDedupe: boolean;
  perSource: Array<{ source: string; label: string; status: string; accepted: number; rejected: number; batches: number }>;
  text: string;
}

export function sourceSummary(latest: ResearchLatest): SourceSummary {
  const bySource = new Map<string, { source: string; label: string; status: string; accepted: number; rejected: number; batches: number; allOk: boolean }>();
  for (const row of latest.sources) {
    const existing = bySource.get(row.source);
    if (!existing) {
      bySource.set(row.source, {
        source: row.source,
        label: sourceName(row.source),
        status: row.status,
        accepted: row.accepted,
        rejected: row.rejected,
        batches: 1,
        allOk: row.status === "ok",
      });
    } else {
      existing.accepted += row.accepted;
      existing.rejected += row.rejected;
      existing.batches += 1;
      existing.allOk = existing.allOk && row.status === "ok";
      if (existing.status === "ok" && row.status !== "ok") existing.status = row.status;
    }
  }
  const perSource = [...bySource.values()].map((entry) => ({
    source: entry.source,
    label: entry.label,
    status: entry.allOk ? "ok" : entry.status === "failed" ? "failed" : "partial",
    accepted: entry.accepted,
    rejected: entry.rejected,
    batches: entry.batches,
  }));
  const completed = perSource.filter((entry) => entry.status === "ok").length;
  const incomplete = perSource.length - completed;
  const batches = latest.sources.length;
  const deduped = batches !== perSource.length;
  const text = `${perSource.length} 个来源${deduped ? `（${batches} 批）` : ""} · ${completed} 个完成${incomplete ? ` · ${incomplete} 个未完成` : ""}`;
  return {
    batches,
    distinctSources: perSource.length,
    completed,
    distinctDedupe: deduped,
    perSource,
    text,
  };
}

export function briefSummaryText(input: {
  latest: ResearchLatest | null;
  itemsCount: number;
  hasNext: boolean;
  totalKnown: number | null;
}): string {
  const base = input.totalKnown !== null
    ? `本页 ${input.itemsCount} 条 · 共 ${input.totalKnown} 条`
    : `本页 ${input.itemsCount} 条${input.hasNext ? " · 还有更多" : ""}`;
  return base;
}

export function cardGroundedText(input: {
  why: { blocks: ResearchGuideBlock[] } | null;
  reason: ResearchReason | null;
}): string {
  const block = input.why?.blocks.find((b) => b.kind === "fact" || b.kind === "explanation" || b.kind === "limit");
  if (block && block.text.trim()) return block.text;
  if (input.reason === "direct") return "命中你关注的方向或问题；尚无同版可引用片段。";
  if (input.reason === "bridge") return "与已关注的方法相关；尚无同版可引用片段。";
  if (input.reason === "explore") return "用于拓展视野；尚无同版可引用片段。";
  return "尚无摘要与推荐依据；只提供题录与来源。";
}
