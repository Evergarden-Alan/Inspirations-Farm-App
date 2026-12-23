import assert from "node:assert/strict";
import test from "node:test";
import { extractTitle, insertIntoDailyNotesSection, stripHeading, transformWikilinkImages } from "../src/lib/markdown-utils.ts";

test("blank note is rejected before writing undefined", () => {
  assert.throws(() => insertIntoDailyNotesSection("- **09:00** x", "10:00", "  \n\t"), /note|empty|blank/i);
});

test("missing notes section is created after summary body before next section", () => {
  const content = "# 本日总结\n\n总结正文第一行\n\n---\n# 其它\n";
  const out = insertIntoDailyNotesSection(content, "10:00", "新杂记");
  assert.match(out, /总结正文第一行\n\n## 今日杂记\n\n- \*\*10:00\*\* 新杂记/);
  assert.ok(out.indexOf("总结正文第一行") < out.indexOf("## 今日杂记"));
  assert.ok(out.indexOf("## 今日杂记") < out.indexOf("# 其它"));
});

test("image transform ignores arbitrary-length inline backticks and encodes parentheses", () => {
  assert.equal(
    transformWikilinkImages("``![[Pasted image (1).png]]`` ![[Pasted image (1).png]]"),
    "``![[Pasted image (1).png]]`` ![](/api/attachment?file=Pasted%20image%20%281%29.png)",
  );
});

test("title extraction and stripping ignore fenced code headings", () => {
  const body = "```md\n# fake\n```\n# real";
  assert.equal(extractTitle(body), "real");
  assert.equal(stripHeading(body), "```md\n# fake\n```");
});
