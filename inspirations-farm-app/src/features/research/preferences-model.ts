export interface InterestDraft {
  id: string;
  label: string;
  terms: string;
  priority: "1" | "2" | "3";
  mode: "deep" | "light";
  paused: boolean;
}

export interface PreferencesDraft {
  interests: InterestDraft[];
  mix: [string, string, string];
  limit: string;
}

export function toDraft(config: {
  interests: Array<{ id: string; label: string; terms: string[]; priority: 1 | 2 | 3; mode: "deep" | "light"; paused: boolean }>;
  mix: [number, number, number];
  limit: number;
}): PreferencesDraft {
  return {
    interests: config.interests.map((i) => ({
      id: i.id, label: i.label, terms: i.terms.join("、"),
      priority: String(i.priority) as "1" | "2" | "3", mode: i.mode, paused: i.paused,
    })),
    mix: [String(config.mix[0]), String(config.mix[1]), String(config.mix[2])],
    limit: String(config.limit),
  };
}

export function parseTerms(raw: string): string[] {
  return raw.split(/[、,，;；\n]/).map((t) => t.trim()).filter(Boolean);
}

export const MAX_INTERESTS = 64;
export const MAX_TERMS = 12;
export const MAX_LABEL = 80;
export const MAX_TERM = 80;
export const MAX_CONFIG_BYTES = 60000;

function hasControl(value: string): boolean {
  return Array.from(value).some((ch) => /\p{C}/u.test(ch));
}

export function fromDraft(draft: PreferencesDraft) {
  const mix = draft.mix.map((v) => (v.trim() === "" ? NaN : Number(v)));
  const limit = draft.limit.trim() === "" ? NaN : Number(draft.limit);
  return {
    interests: draft.interests.map((i) => ({
      id: i.id, label: i.label.trim(), terms: parseTerms(i.terms),
      priority: Number(i.priority) as 1 | 2 | 3, mode: i.mode, paused: i.paused,
    })),
    mix,
    limit,
  };
}

export function validateDraft(draft: PreferencesDraft): { ok: true; config: {
  interests: Array<{ id: string; label: string; terms: string[]; priority: 1 | 2 | 3; mode: "deep" | "light"; paused: boolean }>;
  mix: [number, number, number];
  limit: number;
} } | { ok: false; error: string } {
  const config = fromDraft(draft);
  if (config.interests.length > MAX_INTERESTS) return { ok: false, error: `关注方向最多 ${MAX_INTERESTS} 项` };
  if (config.interests.some((i) => !i.label)) return { ok: false, error: "请填写方向或问题名称" };
  if (config.interests.some((i) => i.label.length > MAX_LABEL || hasControl(i.label))) {
    return { ok: false, error: `方向或问题名称最多 ${MAX_LABEL} 字，且不能包含控制字符` };
  }
  const labels = new Set(config.interests.map((i) => i.label.normalize("NFKC").toLowerCase()));
  if (labels.size !== config.interests.length) return { ok: false, error: "方向或问题名称不能重复" };
  for (const interest of config.interests) {
    if (interest.terms.length < 1) return { ok: false, error: "每个方向至少填写一个匹配词" };
    if (interest.terms.length > MAX_TERMS) return { ok: false, error: `每个方向最多 ${MAX_TERMS} 个匹配词` };
    if (interest.terms.some((term) => term.length > MAX_TERM || hasControl(term))) {
      return { ok: false, error: `每个匹配词最多 ${MAX_TERM} 字，且不能包含控制字符` };
    }
  }
  if (config.mix.some((v) => !Number.isInteger(v) || v < 0 || v > 100) || config.mix.reduce((a, b) => a + b, 0) !== 100) {
    return { ok: false, error: "比例须为非负整数且合计 100" };
  }
  if (!Number.isInteger(config.limit) || config.limit < 1 || config.limit > 30) {
    return { ok: false, error: "每期条数须在 1–30 之间" };
  }
  const clean = { ...config, mix: config.mix as [number, number, number], limit: config.limit };
  if (new TextEncoder().encode(JSON.stringify(clean)).length > MAX_CONFIG_BYTES) {
    return { ok: false, error: "关注配置过大，请精简后重试" };
  }
  return { ok: true, config: clean };
}

export function countTerms(raw: string): number {
  return parseTerms(raw).length;
}

export function localMatchPreview(draft: PreferencesDraft, sample: { title: string; abstract: string | null }): string[] {
  const haystack = `${sample.title}\n${sample.abstract ?? ""}`.normalize("NFKC").toLowerCase();
  const hits: string[] = [];
  for (const interest of draft.interests) {
    if (interest.paused) continue;
    for (const term of parseTerms(interest.terms)) {
      if (term.normalize("NFKC").toLowerCase() && haystack.includes(term.normalize("NFKC").toLowerCase())) {
        hits.push(interest.label.trim() || "未命名方向");
        break;
      }
    }
  }
  return hits;
}
