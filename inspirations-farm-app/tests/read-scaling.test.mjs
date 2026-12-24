import assert from "node:assert/strict";
import test from "node:test";
import { mapWithConcurrency } from "../src/lib/bounded-map.ts";
import {
  withReadMetrics,
  recordGitHubRequest,
  recordGitHubError,
  classifyReadError,
} from "../src/lib/read-metrics.ts";
import { loadInspirationsFromFiles } from "../src/lib/github.ts";

test("mapWithConcurrency preserves order and bounds active workers", async () => {
  let active = 0;
  let peak = 0;
  const items = Array.from({ length: 20 }, (_, i) => i);
  const result = await mapWithConcurrency(items, 4, async (item) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return item * 2;
  });
  assert.deepEqual(result, items.map((n) => n * 2));
  assert.equal(peak <= 4, true);
  assert.equal(peak >= 2, true);
});

test("read metrics count requests/errors without private payload", async () => {
  const { summary } = await withReadMetrics("listInspirations", 2, async () => {
    recordGitHubRequest();
    recordGitHubRequest();
    recordGitHubError(classifyReadError(new Error("timed out")));
    return { items: ["PRIVATE NOTE CONTENT"] };
  });
  assert.equal(summary.files, 2);
  assert.equal(summary.requests, 2);
  assert.ok(summary.durationMs >= 0);
  assert.equal(summary.errors.timeout, 1);
  assert.ok(!JSON.stringify(summary).includes("PRIVATE NOTE CONTENT"));
});

test("error classification covers timeout, rate limit, not found and server errors", () => {
  const timeout = Object.assign(new Error("timeout"), { name: "TimeoutError" });
  assert.equal(classifyReadError(timeout), "timeout");
  assert.equal(classifyReadError({ status: 404 }), "not_found");
  assert.equal(classifyReadError({ status: 503 }), "http_5xx");
  assert.equal(classifyReadError({ status: 403, name: "GitHubRateLimitError" }), "rate_limit");
  assert.equal(classifyReadError(new Error("parse")), "unknown");
});

test("inspiration loader bounds concurrency, isolates per-file failures and timeouts", async () => {
  const files = Array.from({ length: 10 }, (_, i) => ({
    name: `${i}.md`,
    path: `Inspirations/${i}.md`,
    sha: "a".repeat(40),
    size: 10,
  }));
  let active = 0;
  let peak = 0;
  const items = await loadInspirationsFromFiles(files, async (path) => {
    active += 1;
    peak = Math.max(peak, active);
    const index = Number(path.match(/(\d+)\.md$/)[1]);
    try {
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (index === 2) throw Object.assign(new Error("Read timed out"), { name: "TimeoutError" });
      if (index === 3) throw new Error("boom");
      return `---\ntype: inspiration\nstatus: active\n---\n# 标题 ${index}\n`;
    } finally {
      active -= 1;
    }
  }, { concurrency: 3, perFileTimeoutMs: 100 });
  assert.ok(peak <= 3);
  assert.equal(items.length, 10);
  assert.equal(items[2].parseError, "Read timed out");
  assert.match(items[3].parseError, /^Load failed:/);
  assert.equal(items[0].parseError, undefined);
  assert.match(items[0].title, /标题 0/);
});

test("non-cooperative loader times out promptly and cooperative loader receives abort", async () => {
  const file = [{ name: "never.md", path: "Inspirations/never.md", sha: "a".repeat(40), size: 10 }];
  const start = Date.now();
  const outcome = await Promise.race([
    loadInspirationsFromFiles(file, () => new Promise(() => {}), { perFileTimeoutMs: 10 }),
    new Promise((resolve) => setTimeout(() => resolve("hung"), 120)),
  ]);
  assert.notEqual(outcome, "hung", "loader timeout must not wait for a non-cooperative promise");
  assert.equal(outcome[0].parseError, "Read timed out");
  assert.ok(Date.now() - start < 120);

  let aborted = false;
  await loadInspirationsFromFiles(file, (_path, signal) => new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => {
      aborted = true;
      reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    });
  }), { perFileTimeoutMs: 10 });
  assert.equal(aborted, true);
});

test("default concurrency is eight", async () => {
  const files = Array.from({ length: 12 }, (_, i) => ({
    name: `${i}.md`,
    path: `Inspirations/${i}.md`,
    sha: "a".repeat(40),
    size: 10,
  }));
  let active = 0;
  let peak = 0;
  await loadInspirationsFromFiles(files, async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return `---\ntype: inspiration\nstatus: active\n---\n# ok\n`;
  });
  assert.equal(peak, 8);
});
