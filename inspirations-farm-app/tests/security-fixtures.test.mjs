import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const fixture = (name) => readFileSync(
  new URL(`./fixtures/security/${name}`, import.meta.url),
  "utf8",
);

test("mixed-indent fixture preserves tab and two-space sibling shapes", () => {
  const text = fixture("mixed-indent.md");
  assert.ok(text.includes("\n\t- [ ] parent\n  - [ ] sibling"));
});

test("fenced-task fixture has an unindented code line inside the indented fence", () => {
  const text = fixture("fenced-task.md");
  assert.ok(text.includes("\n  ```\ncode\n  ```"));
});

test("adversarial fixtures retain the exact YAML and calendar inputs", () => {
  const tags = JSON.parse(fixture("malformed-tags.json"));
  const dates = JSON.parse(fixture("invalid-dates.json"));
  assert.equal(tags[0], "[");
  assert.equal(tags[1], "safe]\nextraField: injected\n#");
  assert.ok(dates.includes("2026-02-30"));
  assert.ok(dates.includes("2026-13-01"));
});
