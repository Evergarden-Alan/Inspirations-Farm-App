import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("client API sends cookie auth and performs full navigation on 401", () => {
  const api = read("../src/lib/api.ts");
  assert.ok(!api.includes("x-app-pin"));
  assert.ok(!api.includes("app_pin"));
  assert.ok(!api.includes("auth:expired"));
  assert.match(api, /credentials:\s*"same-origin"/);
  assert.match(api, /window\.location\.assign/);
  assert.match(api, /clearAttachmentObjectUrls/);
});

test("workspace shell no longer renders the legacy lock screen", () => {
  const shell = read("../src/components/app-shell/workspace-shell.tsx");
  assert.ok(!shell.includes("LockScreen"));
  assert.ok(!shell.includes("hasPin"));
  assert.ok(!shell.includes("useState"));
  assert.match(shell, /\/api\/auth\/logout/);
  assert.match(shell, /退出/);
});

test("attachments cache clears object URLs on auth loss and legacy PIN is removed", () => {
  const cache = read("../src/lib/attachment-cache.ts");
  assert.match(cache, /revokeObjectURL/);
  assert.match(cache, /clearAttachmentObjectUrls/);
  const image = read("../src/components/proxied-image.tsx");
  assert.ok(!image.includes("new Map"));
  const layout = read("../src/app/layout.tsx");
  const boot = read("../src/lib/theme-boot.ts");
  assert.match(layout, /buildThemeBootScript/);
  assert.match(boot, /removeItem\("app_pin"\)/);
});
