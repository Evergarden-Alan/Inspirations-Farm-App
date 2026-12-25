import assert from "node:assert/strict";
import test from "node:test";

import { WORKSPACE_NAV, workspaceNav } from "../src/components/app-shell/navigation-config.ts";

test("workspace navigation exposes three deep-linkable destinations", () => {
  assert.deepEqual(
    WORKSPACE_NAV.map((item) => item.href),
    ["/", "/inspirations", "/jottings"],
  );

  const hrefs = new Set(WORKSPACE_NAV.map((item) => item.href));
  assert.equal(hrefs.size, WORKSPACE_NAV.length);

  for (const item of WORKSPACE_NAV) {
    assert.ok(item.label.trim().length > 0);
  }
});

test("workspace navigation uses renderable icon ids", () => {
  const allowedIcons = new Set(["calendar", "compass", "lightbulb", "notebook"]);

  for (const item of WORKSPACE_NAV) {
    assert.ok(allowedIcons.has(item.icon));
  }
});


test("discover navigation is opt-in and restores the three original entries when disabled", () => {
  assert.deepEqual(workspaceNav(true).map((x) => x.href), ["/", "/discover", "/inspirations", "/jottings"]);
  assert.deepEqual(workspaceNav(false).map((x) => x.href), ["/", "/inspirations", "/jottings"]);
  assert.equal(new Set(workspaceNav(true).map((x) => x.href)).size, 4);
  assert.equal(new Set(workspaceNav(true).map((x) => x.label)).size, 4);
  assert.equal(workspaceNav(true).find((x) => x.href === "/discover")?.icon, "compass");
});
