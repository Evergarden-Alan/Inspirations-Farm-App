import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handleResearch, envResearchAdapter } from "../src/lib/research-handler.ts";
import { postResearchCommand, readResearchDetail, readResearchPage, readResearchReceipt, ResearchRequestError } from "../src/lib/research-client.ts";

const contract = JSON.parse(
  readFileSync(new URL("../../personal-core/tests/fixtures/research/contract.json", import.meta.url), "utf8"),
);

function req(url, { body, headers = {}, signal } = {}) {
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

test("auth, disabled, unconfigured and write-disabled make zero core calls", async () => {
  let calls = 0;
  const adapter = async () => {
    calls++;
    return Response.json(contract.page);
  };
  const denied = await handleResearch(req("http://x/api/research"), { kind: "page" }, {
    guard: () => Response.json({ ok: false, error: "Unauthorized" }, { status: 401 }),
    enabled: true,
    adapter,
  });
  assert.equal(denied.status, 401);
  assert.equal(calls, 0);
  const disabled = await handleResearch(req("http://x/api/research"), { kind: "page" }, {
    guard: () => null, enabled: false, adapter,
  });
  assert.equal(disabled.status, 503);
  assert.equal((await disabled.json()).code, "RESEARCH_DISABLED");
  const unconfigured = await handleResearch(req("http://x/api/research"), { kind: "page" }, {
    guard: () => null, enabled: true,
  });
  assert.equal(unconfigured.status, 503);
  assert.equal((await unconfigured.json()).code, "RESEARCH_UNCONFIGURED");
  const readDenied = await handleResearch(req("http://x/api/research/commands", { body: contract.command }), { kind: "commands" }, {
    guard: () => Response.json({ ok: false, error: "Forbidden" }, { status: 403 }),
    enabled: true, writeEnabled: true, adapter,
  });
  assert.equal(readDenied.status, 403);
  const writeDisabled = await handleResearch(req("http://x/api/research/commands", { body: contract.command }), { kind: "commands" }, {
    guard: () => null, enabled: true, writeEnabled: false, adapter,
  });
  assert.equal(writeDisabled.status, 503);
  assert.equal((await writeDisabled.json()).code, "RESEARCH_WRITE_DISABLED");
  assert.equal(calls, 0);
});

test("read routes validate query, paths and only forward fixed core paths", async () => {
  const seen = [];
  const adapter = async (path) => {
    seen.push(path);
    if (path.startsWith("/v1/research/works/")) return Response.json(contract.detail);
    if (path === "/v1/research/preferences") return Response.json(contract.preferences);
    if (path.startsWith("/v1/research/objects")) return Response.json(contract.objects);
    if (path.startsWith("/v1/research/operations/")) return Response.json(contract.receipt);
    return Response.json(contract.page);
  };
  const deps = { guard: () => null, enabled: true, adapter };
  const page = await handleResearch(req("http://x/api/research?view=brief&limit=10"), { kind: "page" }, deps);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("Cache-Control"), "private, no-store");
  assert.equal(seen.at(-1), "/v1/research?view=brief&limit=10");
  for (const url of [
    "http://x/api/research?view=nope",
    "http://x/api/research?view=brief&view=brief",
    "http://x/api/research?view=linked",
    "http://x/api/research?view=brief&oid=00000000-0000-4000-8000-000000000001",
    "http://x/api/research?limit=31",
    "http://x/api/research?extra=1",
  ]) {
    const res = await handleResearch(req(url), { kind: "page" }, deps);
    assert.equal(res.status, 400, url);
  }
  const wid = contract.detail.work.wid;
  const detail = await handleResearch(req(`http://x/api/research/works/${wid}?vid=${contract.detail.current.vid}`), { kind: "detail", wid }, deps);
  assert.equal(detail.status, 200);
  assert.equal(seen.at(-1), `/v1/research/works/${wid}?vid=${contract.detail.current.vid}`);
  const badDetail = await handleResearch(req("http://x/api/research/works/not-a-uuid"), { kind: "detail", wid: "not-a-uuid" }, deps);
  assert.equal(badDetail.status, 404);
  const prefs = await handleResearch(req("http://x/api/research/preferences"), { kind: "preferences" }, deps);
  assert.equal(prefs.status, 200);
  const objects = await handleResearch(req("http://x/api/research/objects"), { kind: "objects" }, deps);
  assert.equal(objects.status, 200);
  assert.equal(seen.at(-1), "/v1/research/objects");
  const receipt = await handleResearch(req(`http://x/api/research/operations/${contract.receipt.operationId}`), { kind: "receipt", operationId: contract.receipt.operationId }, deps);
  assert.equal(receipt.status, 200);
  assert.equal(seen.at(-1), `/v1/research/operations/${contract.receipt.operationId}`);
});

test("commands validate body and map conflicts without retry", async () => {
  let calls = 0;
  const matching = (body) => ({ ...contract.receipt, operationId: body.operationId, target: body.target,
    action: body.action, revision: body.expectedRevision + 1 });
  const adapter = async (path, init) => {
    calls++;
    assert.equal(path, "/v1/research/commands");
    assert.equal(init.method, "POST");
    if (init.body.operationId === "00000000-0000-4000-8000-0000000000aa") {
      return Response.json({ error: "revision_conflict", code: "REVISION_CONFLICT" }, { status: 409 });
    }
    return Response.json(matching(init.body));
  };
  const deps = { guard: () => null, enabled: true, writeEnabled: true, adapter };
  const ok = await handleResearch(req("http://x/api/research/commands", { body: contract.command }), { kind: "commands" }, deps);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).operationId, contract.command.operationId);
  const conflict = await handleResearch(req("http://x/api/research/commands", { body: { ...contract.command, operationId: "00000000-0000-4000-8000-0000000000aa" } }), { kind: "commands" }, deps);
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).code, "REVISION_CONFLICT");
  assert.equal(calls, 2);
  for (const body of [
    {},
    { ...contract.command, extra: 1 },
    { ...contract.command, expectedRevision: true },
    { ...contract.command, target: "table:users" },
    { ...contract.command, payload: { ...contract.command.payload, stage: 7 } },
  ]) {
    const res = await handleResearch(req("http://x/api/research/commands", { body }), { kind: "commands" }, deps);
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  assert.equal(calls, 2);
  const badLengthReq = {
    nextUrl: new URL("http://x/api/research/commands"),
    signal: new AbortController().signal,
    headers: new Headers(),
    text: async () => JSON.stringify(contract.command),
  };
  const badLength = await handleResearch(badLengthReq, { kind: "commands" }, deps);
  assert.equal(badLength.status, 400);
  const big = await handleResearch(req("http://x/api/research/commands", { body: { ...contract.command, payload: { ...contract.command.payload, text: "x".repeat(70000) } } }), { kind: "commands" }, deps);
  assert.equal(big.status, 413);
  assert.equal(calls, 2);
});

test("upstream failures map to 503 and never become auth or redirect", async () => {
  const deps = (adapter) => ({ guard: () => null, enabled: true, adapter });
  for (const res of [
    new Response("{}", { status: 401 }),
    new Response("{}", { status: 403 }),
    new Response("", { status: 302, headers: { location: "https://example.invalid" } }),
    new Response(new Uint8Array(524289), { status: 200 }),
    new Response(new Uint8Array([0xff]), { status: 200 }),
    new Response(JSON.stringify({ ...contract.page, snapshot: "bad" }), { status: 200 }),
  ]) {
    const out = await handleResearch(req("http://x/api/research"), { kind: "page" }, deps(async () => res));
    assert.equal(out.status, 503);
  }
  const slow = await handleResearch(req("http://x/api/research"), { kind: "page" }, { ...deps(() => new Promise(() => {})), budgetMs: 25 });
  assert.equal(slow.status, 503);
});

test("env adapter requires all server-side config and write token for writes", async () => {
  const keys = ["FARM_RESEARCH_ENABLED", "FARM_RESEARCH_WRITE_ENABLED", "FARM_CORE_BASE_URL", "FARM_RESEARCH_READ_TOKEN", "FARM_RESEARCH_WRITE_TOKEN"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    for (const k of keys) delete process.env[k];
    assert.equal(envResearchAdapter(), undefined);
    process.env.FARM_RESEARCH_ENABLED = "1";
    process.env.FARM_CORE_BASE_URL = "http://127.0.0.1:1";
    assert.equal(envResearchAdapter(), undefined);
    process.env.FARM_RESEARCH_READ_TOKEN = "r";
    assert.ok(envResearchAdapter());
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

test("research client validates responses, maps conflicts and bounds failure", async () => {
  const matching = { ...contract.receipt, operationId: contract.command.operationId,
    target: contract.command.target, action: contract.command.action,
    revision: contract.command.expectedRevision + 1 };
  const opts = {
    request: async (url) => {
      if (url.endsWith("/commands")) return Response.json(matching);
      if (url.includes("/works/")) return Response.json(contract.detail);
      return Response.json(contract.page);
    },
    signal: new AbortController().signal,
  };
  assert.equal((await readResearchPage("http://x/api/research", opts)).items.length, contract.page.items.length);
  assert.equal((await postResearchCommand("http://x/api/research/commands", contract.command, opts)).status, 200);
  // A mismatched receipt is an unknown result, never unlocked success.
  for (const patch of [{ operationId: "00000000-0000-4000-8000-0000000000ff" }, { target: `work:${"0".repeat(8)}-0000-4000-8000-0000000000ff` },
    { action: "setFlags" }, { revision: matching.revision + 1 }]) {
    await assert.rejects(
      postResearchCommand("http://x/api/research/commands", contract.command, {
        ...opts, request: async () => Response.json({ ...matching, ...patch }),
      }),
      (err) => err instanceof ResearchRequestError && err.code === "RESEARCH_UNAVAILABLE",
    );
  }
  const conflict = await postResearchCommand("http://x/api/research/commands", contract.command, {
    ...opts,
    request: async () => Response.json({ error: "revision_conflict", code: "REVISION_CONFLICT" }, { status: 409 }),
  });
  assert.deepEqual(conflict, { status: 409, code: "REVISION_CONFLICT" });
  await assert.rejects(
    readResearchDetail("http://x/api/research/works/x", { ...opts, request: async () => Response.json({ ...contract.detail, versions: [{ bad: 1 }] }) }),
    (err) => err instanceof ResearchRequestError,
  );
  // Detail wid mismatch is treated as unavailable.
  await assert.rejects(
    readResearchDetail(`http://x/api/research/works/${"00000000-0000-4000-8000-0000000000ff"}`,
      { ...opts, request: async () => Response.json(contract.detail) }),
    (err) => err instanceof ResearchRequestError,
  );
  await assert.rejects(
    readResearchDetail(`http://x/api/research/works/${contract.detail.work.wid}?vid=${"00000000-0000-4000-8000-0000000000ff"}`,
      { ...opts, request: async () => Response.json(contract.detail) }),
    (err) => err instanceof ResearchRequestError,
  );
  await assert.rejects(
    readResearchReceipt(`http://x/api/research/operations/${"00000000-0000-4000-8000-0000000000ff"}`,
      { ...opts, request: async () => Response.json(contract.receipt) }),
    (err) => err instanceof ResearchRequestError,
  );
});

test("detail 409 keeps SNAPSHOT_CHANGED and writes keep definite rejection codes", async () => {
  const opts = (response) => ({
    request: async () => response,
    signal: new AbortController().signal,
  });
  await assert.rejects(
    readResearchDetail(`http://x/api/research/works/${contract.detail.work.wid}`, opts(Response.json({ code: "SNAPSHOT_CHANGED" }, { status: 409 }))),
    (err) => err instanceof ResearchRequestError && err.code === "SNAPSHOT_CHANGED",
  );
  await assert.rejects(
    readResearchPage("http://x/api/research?view=brief", opts(Response.json({ code: "SNAPSHOT_CHANGED" }, { status: 409 }))),
    (err) => err instanceof ResearchRequestError && err.code === "SNAPSHOT_CHANGED",
  );
  const tooLarge = await postResearchCommand("http://x/api/research/commands", contract.command,
    opts(Response.json({ code: "TOO_LARGE" }, { status: 413 })));
  assert.deepEqual(tooLarge, { status: 413, code: "TOO_LARGE" });
  const invalid = await postResearchCommand("http://x/api/research/commands", { ...contract.command, extra: 1 }, opts(Response.json({})));
  assert.deepEqual(invalid, { status: 400, code: "INVALID_INPUT" });
  const disabled = await postResearchCommand("http://x/api/research/commands", contract.command,
    opts(Response.json({ code: "RESEARCH_WRITE_DISABLED" }, { status: 503 })));
  assert.deepEqual(disabled, { status: 503, code: "RESEARCH_WRITE_DISABLED" });
  await assert.rejects(
    postResearchCommand("http://x/api/research/commands", contract.command,
      opts(Response.json({ code: "RESEARCH_UNAVAILABLE" }, { status: 503 }))),
    (err) => err instanceof ResearchRequestError && err.code === "RESEARCH_UNAVAILABLE",
  );
});

test("route files guard before handling and use dynamic params", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  for (const [path, method] of [
    ["../src/app/api/research/route.ts", "GET"],
    ["../src/app/api/research/works/[wid]/route.ts", "GET"],
    ["../src/app/api/research/preferences/route.ts", "GET"],
    ["../src/app/api/research/objects/route.ts", "GET"],
    ["../src/app/api/research/operations/[operationId]/route.ts", "GET"],
  ]) {
    const source = read(path);
    assert.ok(source.includes(`export async function ${method}`), path);
    assert.ok(source.includes("guardApi("), path);
    assert.ok(!source.includes("as any"), path);
  }
  const commands = read("../src/app/api/research/commands/route.ts");
  assert.ok(commands.includes("guardApi(req, { mutation: true })"));
  assert.ok(read("../src/app/api/research/works/[wid]/route.ts").includes("await context.params"));
  assert.ok(read("../src/app/api/research/operations/[operationId]/route.ts").includes("await context.params"));
});
