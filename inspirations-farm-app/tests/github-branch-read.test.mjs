import assert from "node:assert/strict";
import test from "node:test";
import { getFileContent, getRawFile, listInspirations } from "../src/lib/github.ts";

test("REST reads include configured REPO_BRANCH ref", async () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = {
    GITHUB_PAT: process.env.GITHUB_PAT,
    REPO_OWNER: process.env.REPO_OWNER,
    REPO_NAME: process.env.REPO_NAME,
    REPO_BRANCH: process.env.REPO_BRANCH,
  };
  process.env.GITHUB_PAT = "test-pat";
  process.env.REPO_OWNER = "owner";
  process.env.REPO_NAME = "vault";
  process.env.REPO_BRANCH = "feature/review";
  const urls = [];
  globalThis.fetch = async (url, options) => {
    urls.push(String(url));
    const accept = String(options?.headers?.Accept ?? "");
    if (accept.includes("raw")) return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    if (String(url).endsWith("/contents/Inspirations?ref=feature%2Freview")) {
      return new Response(JSON.stringify([{ name: "a.md", path: "Inspirations/a.md", sha: "a".repeat(40), size: 1, type: "file" }]), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({ content: Buffer.from("hello").toString("base64"), encoding: "base64" }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const files = await listInspirations();
    assert.equal(files.length, 1);
    assert.equal(await getFileContent("Journal/Daily/2026-12-24.md"), "hello");
    const raw = await getRawFile("Assets/Sources/a.png");
    assert.equal(new Uint8Array(raw).length, 3);
    assert.ok(urls.every((url) => url.includes("ref=feature%2Freview")), `missing ref in ${urls.join(", ")}`);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
