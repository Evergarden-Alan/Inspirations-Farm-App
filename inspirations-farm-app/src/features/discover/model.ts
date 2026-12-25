export type JobHeader = {
  reportDay: string;
  status: "complete" | "partial" | "failed";
  delivery: "failed" | "sent" | "unknown" | "skipped";
  reported: number;
};

export function summary(today: string, latest: JobHeader | null, mentions: number) {
  if (!latest) return "尚未同步";
  if (latest.reportDay !== today) return "今日尚无可靠报告";
  if (latest.status === "failed") return "本次采集失败";
  if (latest.status === "partial") return `覆盖不全 · 今日已匹配 ${mentions} 条`;
  if (mentions > 0) return `今日日报曾提及 ${mentions} 条公告`;
  return latest.reported === 0 ? "今日日报明确为 0 条" : "结果待核对";
}

export function sourceLink(raw: string): string | null {
  if (!/^https?:\/\//i.test(raw) || /[\s\\\u0000-\u001f\u007f]/u.test(raw)) return null;
  try {
    const u = new URL(raw);
    return u.hostname && !u.username && !u.password ? raw : null;
  } catch {
    return null;
  }
}

export function previewNote(p: {
  positionId: string;
  source: string;
  city: string | null;
  deadlineDate: string | null;
}) {
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(p.positionId) ||
    !sourceLink(p.source)
  ) {
    throw Error("invalid");
  }
  const atom = (s: string | null) =>
    JSON.stringify(s).replace(/[\u0085\u2028\u2029]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  return [
    "---",
    "type: research-application",
    `position_id: ${atom(p.positionId)}`,
    `source_url: ${atom(p.source)}`,
    `city: ${atom(p.city)}`,
    `deadline: ${atom(p.deadlineDate)}`,
    "application_status: null",
    "next_step: null",
    "---",
    "",
    "# 申请记录",
    "",
    "## 我的判断",
    "",
  ].join("\n");
}
