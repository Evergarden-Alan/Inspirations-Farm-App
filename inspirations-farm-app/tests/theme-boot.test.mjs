import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { buildThemeBootScript } from "../src/lib/theme-boot.ts";

function runBoot({ theme = "auto", hours = null, hour = 12, minute = 0 }) {
  const classSet = new Set();
  const meta = { content: "", setAttribute(_name, value) { this.content = value; } };
  const storage = new Map();
  if (theme !== null) storage.set("theme", theme);
  if (hours !== null) storage.set("farm:theme-hours:v1", JSON.stringify(hours));
  const script = buildThemeBootScript();
  const FixedDate = class extends Date {
    constructor() {
      super(2026, 0, 1, hour, minute, 0, 0);
    }
  };
  vm.runInNewContext(script, {
    Date: FixedDate,
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      removeItem: (key) => storage.delete(key),
    },
    document: {
      documentElement: {
        classList: { toggle: (name, force) => (force ? classSet.add(name) : classSet.delete(name)) },
        dataset: {},
      },
      querySelector: () => meta,
    },
  });
  return { dark: classSet.has("dark"), meta: meta.content };
}

test("D-T1 default schedule is 18:00 to 06:00 start-inclusive", () => {
  const cases = [
    [17, 59, false],
    [18, 0, true],
    [23, 59, true],
    [0, 0, true],
    [5, 59, true],
    [6, 0, false],
  ];
  for (const [hour, minute, want] of cases) {
    assert.equal(runBoot({ hour, minute }).dark, want, `${hour}:${minute}`);
  }
});

test("manual modes override schedule and custom ranges apply on cold start", () => {
  assert.equal(runBoot({ theme: "light", hour: 22 }).dark, false);
  assert.equal(runBoot({ theme: "dark", hour: 10 }).dark, true);
  assert.equal(runBoot({ theme: "auto", hours: { start: 600, end: 660 }, hour: 10, minute: 0 }).dark, true);
  assert.equal(runBoot({ theme: "auto", hours: { start: 600, end: 660 }, hour: 11, minute: 0 }).dark, false);
  assert.equal(runBoot({ theme: "auto", hours: { start: 600, end: 600 }, hour: 10 }).dark, false);
  assert.equal(runBoot({ theme: "auto", hours: "bad", hour: 22 }).dark, true);
  assert.equal(runBoot({ hour: 22 }).meta, "#101914");
});
