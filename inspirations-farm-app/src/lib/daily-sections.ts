import { parseMarkdownAst, nodeText } from "./markdown-utils";

export type SectionStatus = "missing" | "ambiguous" | "ready";

export interface SectionRange {
  /** 0-based inclusive line index. */
  start: number;
  /** 0-based exclusive line index. */
  end: number;
}

export interface DaySection {
  status: SectionStatus;
  range?: SectionRange;
}

export interface DailySections {
  schedule: DaySection;
  recent: DaySection;
}

const TITLES = {
  schedule: "当日日程",
  recent: "近期计划",
} as const;

type RootNode = {
  type: string;
  depth?: number;
  position?: { start: { line: number }; end: { line: number } };
  value?: string;
  children?: unknown[];
};

type MdastRootLike = { children: RootNode[] };

function rootH1Lines(root: MdastRootLike, title: string): number[] {
  const lines: number[] = [];
  for (const child of root.children) {
    if (child.type !== "heading" || child.depth !== 1) continue;
    if (nodeText(child).trim() === title) {
      const start = child.position?.start.line;
      if (typeof start === "number") lines.push(start);
    }
  }
  return lines;
}

function sectionFromLines(
  root: MdastRootLike,
  title: string,
  lineCount: number,
  endLineOfHeading: number | undefined,
  startLineOfHeading: number | undefined,
): DaySection {
  if (startLineOfHeading === undefined || endLineOfHeading === undefined) {
    return { status: "missing" };
  }
  const matches = rootH1Lines(root, title);
  if (matches.length !== 1) return { status: "ambiguous" };
  let boundary = lineCount + 1;
  for (const child of root.children) {
    const start = child.position?.start.line;
    if (start === undefined || start <= startLineOfHeading) continue;
    if (child.type === "thematicBreak" || (child.type === "heading" && child.depth === 1)) {
      boundary = Math.min(boundary, start);
    }
  }
  return {
    status: "ready",
    range: {
      start: endLineOfHeading,
      end: boundary - 1,
    },
  };
}

export function dailySections(content: string): DailySections {
  const normalized = content.replace(/\r\n?/g, "\n");
  const root = parseMarkdownAst(normalized) as unknown as MdastRootLike;
  const lineCount = normalized.split("\n").length;
  const pick = (title: string): DaySection => {
    const matches = rootH1Lines(root, title);
    if (matches.length === 0) return { status: "missing" };
    if (matches.length > 1) return { status: "ambiguous" };
    const startLine = matches[0];
    const heading = root.children.find(
      (child) =>
        child.type === "heading" &&
        child.depth === 1 &&
        child.position?.start.line === startLine &&
        nodeText(child).trim() === title,
    );
    return sectionFromLines(root, title, lineCount, heading?.position?.end.line, startLine);
  };
  return { schedule: pick(TITLES.schedule), recent: pick(TITLES.recent) };
}
