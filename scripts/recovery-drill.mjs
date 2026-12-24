import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";

import { parseDailyNotes, parseTasks, stripHeading, transformWikilinkImages } from "../inspirations-farm-app/src/lib/markdown-utils.ts";
import { parseInspirationFile } from "../inspirations-farm-app/src/lib/github.ts";

const ALLOWED_PATHS = ["Journal/Daily", "Inspirations", "Assets/Sources", "Templates"];
const SECRET_SENTINEL = "PRIVATE_SECRET_SHOULD_NOT_APPEAR";

function writeVault(vault) {
  const daily = `---
tags:
  - diary
date: 2026-12-24
---
# 当日日程
- [ ] 恢复演练父任务 ^if-11111111-1111-4111-8111-111111111111
\t- [ ] 恢复演练子任务 ^if-22222222-2222-4222-8222-222222222222
---
# 本日总结
## 今日杂记
- **12:00** 恢复演练杂记 ![[Pasted image 20261224120000.png]]
`;
  const inspiration = `---
type: inspiration
status: active
create: 2026-12-24 12:00:00
priority: p1
tags:
  - recovery
---
# 恢复演练灵感
正文保持不变

## 追加记录
- **2026-12-24 12:05** 追加记录保持不变
`;
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  for (const dir of [
    "Journal/Daily",
    "Inspirations",
    "Assets/Sources",
    "Templates",
  ]) {
    mkdirSync(path.join(vault, dir), { recursive: true });
  }
  writeFileSync(path.join(vault, "Journal/Daily/2026-12-24.md"), daily, "utf8");
  writeFileSync(path.join(vault, "Inspirations/2026-12-24-120000.md"), inspiration, "utf8");
  writeFileSync(path.join(vault, "Assets/Sources/Pasted image 20261224120000.png"), png);
  writeFileSync(path.join(vault, "Templates/Diary_Template.md"), "---\ndate: {{date}}\n---\n# 当日日程\n", "utf8");
  mkdirSync(path.join(vault, "Journal/Private"), { recursive: true });
  writeFileSync(path.join(vault, "Journal/Private/private.md"), SECRET_SENTINEL, "utf8");
  mkdirSync(path.join(vault, "Assets/Other"), { recursive: true });
  writeFileSync(path.join(vault, "Assets/Other/private.txt"), SECRET_SENTINEL, "utf8");
  return { daily, inspiration, png };
}

function copyAllowedVault(source, destination) {
  mkdirSync(destination, { recursive: true });
  for (const relative of ALLOWED_PATHS) {
    const target = path.join(destination, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    cpSync(path.join(source, relative), target, { recursive: true });
  }
}

function listFiles(root) {
  const out = [];
  for (const entry of readdirSync(root)) {
    const full = path.join(root, entry);
    if (statSync(full).isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

const tempRoot = mkdtempSync(path.join(tmpdir(), "farm-recovery-drill-"));
try {
  const vault = path.join(tempRoot, "vault");
  const restored = path.join(tempRoot, "restored");
  const fixtures = writeVault(vault);
  // Secret outside the allowed vault restore boundary must never be copied.
  writeFileSync(path.join(tempRoot, "outside-secret.txt"), SECRET_SENTINEL, "utf8");

  copyAllowedVault(vault, restored);

  const restoredFiles = listFiles(restored);
  const restoredText = restoredFiles
    .filter((file) => file.endsWith(".md"))
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
  assert.ok(!restoredText.includes(SECRET_SENTINEL), "secret outside restore boundary leaked");
  assert.ok(!readFileSync(path.join(restored, "Journal/Daily/2026-12-24.md"), "utf8").includes("PRIVATE_SECRET"));

  const daily = readFileSync(path.join(restored, "Journal/Daily/2026-12-24.md"), "utf8");
  const tasks = parseTasks(daily);
  assert.equal(tasks.length, 2);
  assert.deepEqual(tasks.map((task) => task.taskId), [
    "11111111-1111-4111-8111-111111111111",
    "22222222-2222-4222-8222-222222222222",
  ]);
  assert.equal(tasks[1].parentId, tasks[0].id);

  const notes = parseDailyNotes(daily);
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /恢复演练杂记/);
  const rendered = transformWikilinkImages(notes[0].text);
  assert.match(rendered, /\/api\/attachment\?file=Pasted%20image%2020261224120000\.png/);

  const inspirationText = readFileSync(path.join(restored, "Inspirations/2026-12-24-120000.md"), "utf8");
  const inspiration = parseInspirationFile(
    { name: "2026-12-24-120000.md", path: "Inspirations/2026-12-24-120000.md", sha: "a".repeat(40) },
    inspirationText,
  );
  assert.equal(inspiration.parseError, undefined);
  assert.equal(inspiration.status, "active");
  assert.equal(inspiration.priority, "p1");
  assert.equal(inspiration.patches?.[0]?.content, "追加记录保持不变");
  assert.equal(stripHeading("```md\n# fake\n```\n# real"), "```md\n# fake\n```");

  const originalPng = readFileSync(path.join(vault, "Assets/Sources/Pasted image 20261224120000.png"));
  const restoredPng = readFileSync(path.join(restored, "Assets/Sources/Pasted image 20261224120000.png"));
  assert.equal(sha256(restoredPng), sha256(originalPng));

  assert.deepEqual(restoredFiles.map((file) => path.relative(restored, file)).sort(), [
    "Assets/Sources/Pasted image 20261224120000.png",
    "Inspirations/2026-12-24-120000.md",
    "Journal/Daily/2026-12-24.md",
    "Templates/Diary_Template.md",
  ]);

  console.log(`recovery-drill: passed (tasks=${tasks.length}, notes=${notes.length}, media=1, files=${restoredFiles.length})`);
  // Fixture content was synthetic and read-only; verify no mutation of originals.
  assert.equal(readFileSync(path.join(vault, "Journal/Daily/2026-12-24.md"), "utf8"), fixtures.daily);
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
