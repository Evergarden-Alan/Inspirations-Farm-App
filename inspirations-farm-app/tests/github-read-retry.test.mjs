import assert from "node:assert/strict";
import test from "node:test";
import { githubFetchFor, GitHubApiError } from "../src/lib/github-client.ts";

function jsonResponse(status, body = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

test("GET retries transient 5xx then succeeds; POST never retries", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return calls === 1 ? jsonResponse(503) : jsonResponse(200, { ok: true });
  };
  try {
    const data = await githubFetchFor({ pat: "test-pat" }, "/repos/o/r/contents/x", { method: "GET" });
    assert.deepEqual(data, { ok: true });
    assert.equal(calls, 2);

    calls = 0;
    await assert.rejects(
      () => githubFetchFor({ pat: "test-pat" }, "/repos/o/r/contents/x", { method: "POST", body: "{}" }),
      (error) => error instanceof GitHubApiError && error.status === 503,
    );
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET does not retry 404 and never logs response body", async () => {
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const logs = [];
  let calls = 0;
  console.error = (...args) => logs.push(args.join(" "));
  globalThis.fetch = async () => {
    calls += 1;
    return new Response("PRIVATE_BODY_SHOULD_NOT_LOG", { status: 404 });
  };
  try {
    await assert.rejects(
      () => githubFetchFor({ pat: "test-pat" }, "/repos/o/r/contents/x"),
      (error) => error instanceof GitHubApiError && error.status === 404,
    );
    assert.equal(calls, 1);
    assert.ok(!logs.join(" ").includes("PRIVATE_BODY_SHOULD_NOT_LOG"));
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
  }
});

test("read timeout aborts and is bounded by retries", async () => {
  const originalFetch = globalThis.fetch;
  const originalTimeout = process.env.GITHUB_READ_TIMEOUT_MS;
  process.env.GITHUB_READ_TIMEOUT_MS = "5";
  let calls = 0;
  globalThis.fetch = async (_url, options) => {
    calls += 1;
    return new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => {
        reject(Object.assign(new Error("The operation was aborted"), { name: "TimeoutError" }));
      });
    });
  };
  try {
    await assert.rejects(
      () => githubFetchFor({ pat: "test-pat" }, "/repos/o/r/contents/x"),
      (error) => error?.name === "TimeoutError" || error?.name === "AbortError",
    );
    assert.equal(calls, 3);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalTimeout === undefined) delete process.env.GITHUB_READ_TIMEOUT_MS;
    else process.env.GITHUB_READ_TIMEOUT_MS = originalTimeout;
  }
});
