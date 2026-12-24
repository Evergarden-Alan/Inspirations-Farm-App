import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("server render reads logical date once per request and passes it to loader/dashboard/shell", () => {
  const requestDate = read("../src/lib/request-date.ts");
  assert.match(requestDate, /cache\(/);
  assert.equal((requestDate.match(/getLogicalBeijingDateString\(\)/g) ?? []).length, 1);
  const page = read("../src/app/(workspace)/page.tsx");
  assert.equal((page.match(/getRequestLogicalDate\(\)/g) ?? []).length, 1);
  assert.match(page, /loadTodayWorkspace\(date\)/);
  assert.match(page, /initialSnapshot=\{daily\}/);
  assert.match(page, /initialDate=\{date\}/);
  assert.ok(!page.includes("getLogicalBeijingDateString"));
  const shell = read("../src/components/app-shell/workspace-shell.tsx");
  assert.match(shell, /getRequestLogicalDate\(\)/);
  assert.ok(!shell.includes("getLogicalBeijingDateString"));
  for (const file of ["../src/lib/data.ts", "../src/lib/dashboard-loader.ts"]) {
    assert.ok(!read(file).includes("getLogicalBeijingDateString"), `${file} reads date independently`);
  }
  const loader = read("../src/lib/dashboard-loader.ts");
  assert.match(loader, /loadTodayWorkspace\(/);
  assert.match(loader, /snapshotFromJournal/);
  assert.match(loader, /catch[\s\S]*errorDaySnapshot/);
});

test("logical day provider exposes explicit switchToDate and never auto-switches viewDate", () => {
  const provider = read("../src/components/app-shell/logical-day-provider.tsx");
  assert.match(provider, /switchToDate/);
  assert.match(provider, /setViewDate\(nextDate\)/);
  assert.match(provider, /isLogicalDateString/);
  assert.ok(!/setViewDate\(getLogicalBeijingDateString/.test(provider));
  assert.ok(!/viewDate.*currentLogicalDate/.test(provider));
});
