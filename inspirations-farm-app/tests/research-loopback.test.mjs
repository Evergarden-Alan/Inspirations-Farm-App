import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleResearch, envResearchAdapter, researchEnabled, researchWriteEnabled } from "../src/lib/research-handler.ts";

const SKIP = process.env.B2_LOOPBACK !== "1";
const CORE = join(process.cwd(), "..", "personal-core");
const READ = "loopback-read-token";
const WRITE = "loopback-write-token";

function startFixture(root, { existing = false, scenario = "normal" } = {}) {
  const args = ["-B", join(CORE, "tests", "research_loopback_fixture.py"), root, READ, WRITE, `--scenario=${scenario}`];
  if (existing) args.push("--existing");
  const child = spawn("python3", args, { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  const port = new Promise((resolve, reject) => {
    let buf = "";
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString();
      const line = buf.split("\n")[0];
      if (line.trim()) resolve(Number(line.trim()));
    });
    child.on("exit", (code) => reject(new Error(`core exited ${code}: ${stderr.slice(-400)}`)));
  });
  return { child, port };
}

function stopCore(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once("exit", () => resolve());
    child.kill("SIGTERM");
    setTimeout(() => { try { child.kill("SIGKILL"); } catch {} resolve(); }, 2000);
  });
}

function makeRequest(url, { body, headers = {}, signal } = {}) {
  const raw = body === undefined ? undefined : JSON.stringify(body);
  const h = new Headers(headers);
  if (raw !== undefined) h.set("content-length", String(new TextEncoder().encode(raw).length));
  return {
    nextUrl: new URL(url),
    signal: signal ?? new AbortController().signal,
    headers: h,
    text: async () => raw ?? "",
  };
}

function realAdapter(port, token) {
  return async (path, init) => fetch(`http://127.0.0.1:${port}${path}`, {
    method: init.method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: init.signal,
    redirect: "error",
    cache: "no-store",
  });
}

function sqliteQuery(root, sql) {
  const script = `
import sys, sqlite3
con = sqlite3.connect(sys.argv[1])
print(con.execute(sys.argv[2]).fetchone()[0])
con.close()
`;
  const result = spawnSync("python3", ["-B", "-c", script, join(root, "core.sqlite3"), sql], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
  return Number(result.stdout.trim());
}

function backupRestore(sourceRoot, restoredRoot) {
  const script = `
import sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(CORE)})
from farm_core.snapshot import backup, restore
base = Path(sys.argv[1]).resolve()
backup(Path(sys.argv[2]).resolve(), base / "backup5")
restore(base / "backup5", base / "restored")
`;
  const result = spawnSync("python3", ["-B", "-c", script, restoredRoot.replace(/\/[^/]+$/, ""), sourceRoot, restoredRoot], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`backup/restore failed: ${result.stderr}`);
}

test("research loopback: full cross-layer scenario with lost response and recovery", { skip: SKIP }, async () => {
  const base = mkdtempSync(join(tmpdir(), "farm-research-loopback-"));
  const root = join(base, "v5");
  const restored = join(base, "restored");
  spawnSync("mkdir", ["-m", "700", root]);
  let core = startFixture(root);
  try {
    const port1 = await core.port;
    const deepDeps = { guard: () => null, enabled: true, writeEnabled: true, adapter: realAdapter(port1, WRITE) };
    const readDeps = { guard: () => null, enabled: true, adapter: realAdapter(port1, READ) };

    // 1. Read brief through the real Web handler and proxy.
    const pageRes = await handleResearch(makeRequest("http://x/api/research?view=brief"), { kind: "page" }, readDeps);
    assert.equal(pageRes.status, 200);
    assert.equal(pageRes.headers.get("Cache-Control"), "private, no-store");
    const page = await pageRes.json();
    assert.ok(page.items.length >= 1);
    const card = page.items.find((item) => item.title === "Working Memory and Proof Search");
    assert.ok(card, "synthetic paper card missing");
    const wid = card.wid;

    // 2. Detail with two editions (v1 and v2) and choose v1.
    const detailRes = await handleResearch(makeRequest(`http://x/api/research/works/${wid}`), { kind: "detail", wid }, readDeps);
    assert.equal(detailRes.status, 200);
    const detail = await detailRes.json();
    const v1 = detail.versions.find((v) => v.edition.endsWith("v1"));
    const v2 = detail.versions.find((v) => v.edition.endsWith("v2"));
    assert.ok(v1 && v2, "expected v1 and v2 editions");
    assert.equal(detail.reading.vid, detail.current.vid);

    // 3. Save flags and checkpoint stage 3 on v1.
    const opFlags = "00000000-0000-4000-8000-0000000a0001";
    const flags = await handleResearch(makeRequest("http://x/api/research/commands", {
      body: { operationId: opFlags, target: `work:${wid}`, expectedRevision: 0,
        action: "checkpoint", payload: { vid: v1.vid, stage: 3, text: "对照？", locator: "§3" } },
    }), { kind: "commands" }, deepDeps);
    assert.equal(flags.status, 200);
    const receipt1 = await flags.json();
    assert.equal(receipt1.revision, 1);

    // 4. Switch to light and back to deep; notes and stage persist.
    const light = await handleResearch(makeRequest("http://x/api/research/commands", {
      body: { operationId: "00000000-0000-4000-8000-0000000a0002", target: `work:${wid}`,
        expectedRevision: 1, action: "setMode", payload: { mode: "light" } },
    }), { kind: "commands" }, deepDeps);
    assert.equal(light.status, 200);
    const deep = await handleResearch(makeRequest("http://x/api/research/commands", {
      body: { operationId: "00000000-0000-4000-8000-0000000a0003", target: `work:${wid}`,
        expectedRevision: 2, action: "setMode", payload: { mode: "deep" } },
    }), { kind: "commands" }, deepDeps);
    assert.equal(deep.status, 200);
    const afterMode = await (await handleResearch(makeRequest(`http://x/api/research/works/${wid}?vid=${v1.vid}`), { kind: "detail", wid }, readDeps)).json();
    assert.equal(afterMode.reading.stage, 3);
    assert.equal(afterMode.reading.notes[2].text, "对照？");
    assert.equal(afterMode.library.mode, "deep");

    // 5. v2 shares saved/mode but does not inherit v1 personal notes.
    const saved = await handleResearch(makeRequest("http://x/api/research/commands", {
      body: { operationId: "00000000-0000-4000-8000-0000000a0004", target: `work:${wid}`,
        expectedRevision: 3, action: "setFlags", payload: { saved: true, later: false } },
    }), { kind: "commands" }, deepDeps);
    assert.equal(saved.status, 200);
    const v2detail = await (await handleResearch(makeRequest(`http://x/api/research/works/${wid}?vid=${v2.vid}`), { kind: "detail", wid }, readDeps)).json();
    assert.equal(v2detail.library.saved, true);
    assert.equal(v2detail.library.mode, "deep");
    assert.equal(v2detail.reading.vid, v2.vid);
    assert.equal(v2detail.reading.stage, 0);
    assert.equal(v2detail.reading.notes[2].text, "");

    // 6. Second tab with stale revision conflicts (409) and writes nothing.
    const stale = await handleResearch(makeRequest("http://x/api/research/commands", {
      body: { operationId: "00000000-0000-4000-8000-0000000a0005", target: `work:${wid}`,
        expectedRevision: 0, action: "setFlags", payload: { saved: false, later: true } },
    }), { kind: "commands" }, deepDeps);
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, "REVISION_CONFLICT");

    // 7. Simulate a write that succeeds in Core but whose response is lost.
    const lostOp = "00000000-0000-4000-8000-0000000a0006";
    const lostBody = { operationId: lostOp, target: `work:${wid}`, expectedRevision: 4,
      action: "setStage", payload: { vid: v1.vid, stage: 5 } };
    const lostDeps = {
      guard: () => null, enabled: true, writeEnabled: true,
      adapter: async (path, init) => {
        await realAdapter(port1, WRITE)(path, init);
        throw new Error("response lost after commit");
      },
    };
    const lost = await handleResearch(makeRequest("http://x/api/research/commands", { body: lostBody }), { kind: "commands" }, lostDeps);
    assert.equal(lost.status, 503);

    // 8. Look up the receipt by original operationId; confirm the write applied.
    const receiptRes = await handleResearch(makeRequest(`http://x/api/research/operations/${lostOp}`), { kind: "receipt", operationId: lostOp }, readDeps);
    assert.equal(receiptRes.status, 200);
    const lostReceipt = await receiptRes.json();
    assert.equal(lostReceipt.revision, 5);
    assert.equal(lostReceipt.oneline, undefined);
    const v1after = await (await handleResearch(makeRequest(`http://x/api/research/works/${wid}?vid=${v1.vid}`), { kind: "detail", wid }, readDeps)).json();
    assert.equal(v1after.reading.stage, 5);
    assert.equal(v1after.library.revision, 5);

    // 9. Write-disabled mode still allows receipt lookup but rejects new writes.
    const noWriteDeps = { guard: () => null, enabled: true, writeEnabled: false, adapter: realAdapter(port1, WRITE) };
    const blocked = await handleResearch(makeRequest("http://x/api/research/commands", {
      body: { ...lostBody, operationId: "00000000-0000-4000-8000-0000000a0007", expectedRevision: 5 },
    }), { kind: "commands" }, noWriteDeps);
    assert.equal(blocked.status, 503);
    assert.equal((await blocked.json()).code, "RESEARCH_WRITE_DISABLED");
    const receiptWhileOff = await handleResearch(makeRequest(`http://x/api/research/operations/${lostOp}`), { kind: "receipt", operationId: lostOp }, { guard: () => null, enabled: true, adapter: realAdapter(port1, READ) });
    assert.equal(receiptWhileOff.status, 200);
    assert.deepEqual(await receiptWhileOff.json(), lostReceipt);

    // 10. Stop, verify row counts, backup + restore to a new directory, run on a new port.
    await stopCore(core.child);
    const beforeReceipts = sqliteQuery(root, "SELECT count(*) FROM rs_receipt");
    const beforeRead = sqliteQuery(root, "SELECT count(*) FROM rs_read");
    assert.equal(beforeReceipts, 5);
    assert.equal(beforeRead, 1); // rs_read rows are per vid, updated in place
    backupRestore(root, restored);
    assert.equal(sqliteQuery(restored, "SELECT count(*) FROM rs_receipt"), 5);
    assert.equal(sqliteQuery(restored, "SELECT max(rev) FROM rs_library"), 5);
    core = startFixture(restored, { existing: true });
    const port2 = await core.port;
    assert.notEqual(port2, port1);
    const restoredDeps = { guard: () => null, enabled: true, writeEnabled: true, adapter: realAdapter(port2, WRITE) };
    const restoredRead = { guard: () => null, enabled: true, adapter: realAdapter(port2, READ) };

    // 11. Replay original command and id after restore: same receipt, no duplicate rows.
    const replay = await handleResearch(makeRequest("http://x/api/research/commands", { body: lostBody }), { kind: "commands" }, restoredDeps);
    assert.equal(replay.status, 200);
    assert.deepEqual(await replay.json(), lostReceipt);
    const finalDetail = await (await handleResearch(makeRequest(`http://x/api/research/works/${wid}?vid=${v1.vid}`), { kind: "detail", wid }, restoredRead)).json();
    assert.equal(finalDetail.library.revision, 5);
    assert.equal(finalDetail.reading.stage, 5);
    const finalReceipt = await (await handleResearch(makeRequest(`http://x/api/research/operations/${lostOp}`), { kind: "receipt", operationId: lostOp }, restoredRead)).json();
    assert.deepEqual(finalReceipt, lostReceipt);
    // Replay did not duplicate receipts, reading rows or revision.
    assert.equal(sqliteQuery(restored, "SELECT count(*) FROM rs_receipt"), beforeReceipts);
    assert.equal(sqliteQuery(restored, "SELECT count(*) FROM rs_read"), beforeRead);
    assert.equal(sqliteQuery(restored, "SELECT max(rev) FROM rs_library"), 5);
    assert.equal(sqliteQuery(restored, "SELECT count(*) FROM rs_card"), page.items.length);
    const objects = await (await handleResearch(makeRequest("http://x/api/research/objects"), { kind: "objects" }, restoredRead)).json();
    assert.equal(objects.items.length, 0);
  } finally {
    await stopCore(core.child);
    rmSync(base, { recursive: true, force: true });
  }
});

async function withFixture(scenario, fn) {
  const base = mkdtempSync(join(tmpdir(), "farm-research-edge-"));
  const root = join(base, "v5");
  spawnSync("mkdir", ["-m", "700", root]);
  const core = startFixture(root, { scenario });
  try {
    const port = await core.port;
    await fn(port);
  } finally {
    await stopCore(core.child);
    rmSync(base, { recursive: true, force: true });
  }
}

test("research loopback: edge pages pass real Core to Web contract", { skip: SKIP }, async () => {
  // Failed day fallback: issue carries original day and seq.
  await withFixture("fallback", async (port) => {
    const readDeps = { guard: () => null, enabled: true, adapter: realAdapter(port, READ) };
    const res = await handleResearch(makeRequest("http://x/api/research?view=brief"), { kind: "page" }, readDeps);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.latest.status, "failed");
    assert.equal(data.issue.day, "2026-12-25");
    assert.equal(data.issue.seq, 1);
    assert.ok(data.items.length >= 1);
  });
  // Saved without recommendation: reason and why are null.
  await withFixture("saved", async (port) => {
    const readDeps = { guard: () => null, enabled: true, adapter: realAdapter(port, READ) };
    const res = await handleResearch(makeRequest("http://x/api/research?view=saved"), { kind: "page" }, readDeps);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(data.items.length >= 1);
    const item = data.items.find((i) => i.title === "No Abstract Entry");
    assert.ok(item);
    assert.equal(item.reason, null);
    assert.equal(item.why, null);
  });
  // Retracted card: status withdrawn, hidden content, no extra fields.
  await withFixture("retracted", async (port) => {
    const readDeps = { guard: () => null, enabled: true, adapter: realAdapter(port, READ) };
    const res = await handleResearch(makeRequest("http://x/api/research?view=brief"), { kind: "page" }, readDeps);
    assert.equal(res.status, 200);
    const data = await res.json();
    const item = data.items.find((i) => i.status === "withdrawn");
    assert.ok(item);
    assert.equal(item.title, "");
    assert.equal(item.why, null);
    assert.equal(Object.hasOwn(item, "withdrawn"), false);
  });
});

test("research env adapter and feature flags are independently gated", () => {
  const keys = ["FARM_RESEARCH_ENABLED", "FARM_RESEARCH_WRITE_ENABLED", "FARM_CORE_BASE_URL", "FARM_RESEARCH_READ_TOKEN", "FARM_RESEARCH_WRITE_TOKEN"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    for (const k of keys) delete process.env[k];
    assert.equal(researchEnabled(), false);
    assert.equal(researchWriteEnabled(), false);
    assert.equal(envResearchAdapter(), undefined);
    process.env.FARM_RESEARCH_ENABLED = "1";
    process.env.FARM_CORE_BASE_URL = "http://127.0.0.1:1";
    process.env.FARM_RESEARCH_READ_TOKEN = "r";
    assert.ok(envResearchAdapter());
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});
