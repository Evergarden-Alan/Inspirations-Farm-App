import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("api helper exposes operation calls and only retries GET requests", () => {
  const api = read("../src/lib/api.ts");
  assert.match(api, /export async function apiOperation/);
  assert.match(api, /export async function getOperationStatus/);
  assert.match(api, /\/api\/operations/);
  assert.match(api, /method === "GET"/);
  assert.match(api, /retryOnNetworkError/);
  assert.match(api, /pending_verification/);
  assert.match(api, /createOperationId\(\)/);
});

test("UI components write only through apiOperation", () => {
  for (const file of [
    "../src/features/capture/use-text-capture.tsx",
    "../src/components/app-shell/capture-fab.tsx",
    "../src/features/inspirations/inspiration-feed.tsx",
    "../src/features/jottings/jottings-card.tsx",
    "../src/features/daily/daily-dashboard.tsx",
  ]) {
    const source = read(file);
    assert.ok(!/method:\s*["'](?:POST|PUT|PATCH|DELETE)["']/.test(source), `${file} still sends direct mutation method`);
  }
  const capture = read("../src/features/capture/use-text-capture.tsx");
  assert.match(capture, /apiOperation\(\s*"createInspiration"/);
  assert.match(capture, /apiOperation\(\s*"addNote"/);
  assert.match(read("../src/features/inspirations/inspiration-feed.tsx"), /apiOperation\(\s*"appendInspirationPatch"/);
  assert.match(read("../src/features/jottings/jottings-card.tsx"), /apiOperation\(\s*"attachImage"/);
  assert.match(read("../src/features/daily/daily-dashboard.tsx"), /apiOperation\(\s*"setTaskDone"/);
  assert.match(read("../src/features/daily/daily-dashboard.tsx"), /apiOperation\(\s*"saveFocusSession"/);
});

test("daily updates keep jottings baseRevision synchronized", () => {
  const jottings = read("../src/features/jottings/jottings-card.tsx");
  const start = jottings.indexOf("function handleDailyUpdate");
  const end = jottings.indexOf("window.addEventListener", start);
  const listener = jottings.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(listener, /setDaySnapshot\(/);
  assert.match(listener, /responseToDaySnapshot\(/);

  const daily = read("../src/features/daily/daily-dashboard.tsx");
  for (const handler of ["handleToggle", "handleAddTask", "handleAddSub"]) {
    const fnStart = daily.indexOf(`async function ${handler}`);
    const fnEnd = daily.indexOf("// ──", fnStart);
    assert.ok(fnStart >= 0 && fnEnd > fnStart, `${handler} not found`);
    assert.match(daily.slice(fnStart, fnEnd), /publishDaily|dispatchEvent/);
  }
});

test("daily pending operations are surfaced and verified before replay", () => {
  const daily = read("../src/features/daily/daily-dashboard.tsx");
  assert.match(daily, /getOperationStatus/);
  assert.match(daily, /pendingOperation/);
  assert.match(daily, /targetDate/);
  assert.match(daily, /核对结果/);
  assert.ok(!daily.includes('result.state === "pending_verification" ? 503'));
});

test("capture surfaces bind every operation to a pending intent before submit", () => {
  for (const file of [
    "../src/features/capture/use-text-capture.tsx",
    "../src/features/jottings/jottings-card.tsx",
    "../src/features/inspirations/inspiration-feed.tsx",
  ]) {
    const source = read(file);
    assert.match(source, /usePendingOperations/);
    assert.match(source, /getOperationStatus/);
    assert.match(source, /operationId: operation\.operationId/);
  }
  const capture = read("../src/features/capture/use-text-capture.tsx");
  assert.match(capture, /markPending\(operation\)/);
  assert.match(read("../src/features/capture/capture-sheet.tsx"), /PendingOperationNotice/);
  assert.match(read("../src/features/inspirations/inspiration-feed.tsx"), /PendingOperationNotice/);
  assert.match(read("../src/features/jottings/jottings-card.tsx"), /PendingOperationNotice/);
  const feed = read("../src/features/inspirations/inspiration-feed.tsx");
  const apiCalls = [...feed.matchAll(/apiOperation\(\s*\n?\s*"([A-Za-z]+)"/g)];
  const kinds = new Set(apiCalls.map((match) => match[1]));
  for (const kind of [
    "createInspiration",
    "appendInspirationPatch",
    "pushIdeaToDaily",
    "setInspirationStatus",
    "deleteInspiration",
  ]) {
    assert.ok(kinds.has(kind), `missing ${kind}`);
  }
  for (const match of apiCalls) {
    const start = match.index ?? 0;
    const window = feed.slice(start, start + 700);
    assert.match(
      window,
      /operationId: operation\.operationId/,
      `${match[1]} missing operationId`,
    );
  }
});

test("client requests use generation gates, sourced events and per-idea append drafts", () => {
  const daily = read("../src/features/daily/daily-dashboard.tsx");
  const jottings = read("../src/features/jottings/jottings-card.tsx");
  const feed = read("../src/features/inspirations/inspiration-feed.tsx");
  for (const source of [daily, jottings, feed]) {
    assert.match(source, /createRequestGate/);
    assert.match(source, /sourceId/);
    assert.match(source, /detail\??\.sourceId/);
  }
  assert.ok(!daily.includes('new CustomEvent("daily:updated")'));
  assert.ok(!jottings.includes('new CustomEvent("daily:updated")'));
  assert.match(jottings, /loadDateDraft|saveDateDraft/);
  assert.match(feed, /appendDrafts/);
  assert.match(feed, /appendDrafts\[item\.id\]/);
  assert.ok(!feed.includes('const [appendText, setAppendText] = useState("")'));
});
