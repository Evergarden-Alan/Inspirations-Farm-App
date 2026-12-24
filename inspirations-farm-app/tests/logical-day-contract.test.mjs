import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("logical day provider recalibrates on timer/visibility/online/focus and only switches on user action", () => {
  const source = read("../src/components/app-shell/logical-day-provider.tsx");
  assert.match(source, /getNextLogicalDayBoundary/);
  assert.match(source, /visibilitychange/);
  assert.match(source, /online/);
  assert.match(source, /switchToCurrentDate/);
  assert.match(source, /switchToDate\(currentLogicalDate\)/);
  assert.ok(!/setViewDate\(getLogicalBeijingDateString\(/.test(source));
});

test("workspace shell passes server logical date and clients consume viewDate", () => {
  const shell = read("../src/components/app-shell/workspace-shell.tsx");
  assert.match(shell, /LogicalDayProvider/);
  assert.match(shell, /initialDate/);
  for (const file of ["daily/daily-dashboard.tsx", "jottings/jottings-card.tsx", "inspirations/inspiration-feed.tsx"]) {
    const source = read(`../src/features/${file}`);
    assert.match(source, /useLogicalDay/);
    assert.ok(!source.includes("getLogicalBeijingDateString()"));
  }
});
