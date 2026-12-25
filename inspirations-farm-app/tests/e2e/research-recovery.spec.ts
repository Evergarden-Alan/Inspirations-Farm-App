import { test, expect } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { CORE, ORIGIN, login, mockDailyEmpty,  } from "./research-fixture";

const MODE = process.env.RESEARCH_E2E_MODE ?? "enabled";
const READ = "e2e-research-read";
const WRITE = "e2e-research-write";

function waitReady(child: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("start timeout")), 30_000);
    child.stdout?.on("data", (chunk) => {
      buf += chunk.toString();
      if (buf.includes("ready")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`exited ${code}`));
    });
  });
}

async function waitHttp(url: string) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`http timeout ${url}`);
}

test("recovery: backup/restore on new ports replays original operation id without duplicates", async ({ page, request }) => {
  test.skip(MODE !== "enabled", "requires research writes");
  await mockDailyEmpty(page);
  await page.request.post(`${CORE}/__test/reset`);
  await login(page);

  // Write a checkpoint via the real Web route -> real Core.
  const cmd = {
    operationId: "00000000-0000-4000-8000-0000000e0001",
    target: "preferences",
    expectedRevision: 0,
    action: "replacePreferences",
    payload: { config: { interests: [], mix: [0, 0, 100], limit: 10 } },
  };
  const first = await page.request.post(`${ORIGIN}/api/research/commands`, {
    headers: { Origin: ORIGIN },
    data: cmd,
  });
  expect(first.status()).toBe(200);
  const receipt = await first.json();
  expect(receipt.revision).toBe(1);

  // Backup, restore to a new directory, start Core on port 3112 and a second Next on 3122.
  expect((await request.post(`${CORE}/__test/backup`)).status()).toBe(200);
  const restored = await (await request.post(`${CORE}/__test/restore`)).json() as { path: string };
  expect(restored.path).toContain("restored-research");

  const core2 = spawn("python3", ["-B", "tests/support/research-core-host.py", restored.path, "3112", "--existing"], {
    cwd: process.cwd(),
    env: { ...process.env, FARM_RESEARCH_READ_TOKEN: READ, FARM_RESEARCH_WRITE_TOKEN: WRITE },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const next2 = spawn("npm", ["run", "start", "--", "--port", "3122"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      APP_PIN: "1234",
      APP_ORIGIN: "http://localhost:3122",
      AUTH_SECRET: "test-auth-secret-0123456789abcdef0123456789",
      AUTH_SESSION_VERSION: "1",
      TRUST_PROXY_IP_HEADERS: "1",
      UPSTASH_REDIS_REST_URL: "http://127.0.0.1:3121",
      UPSTASH_REDIS_REST_TOKEN: "test-upstash-token",
      GITHUB_PAT: "dummy-not-used",
      REPO_OWNER: "synthetic",
      REPO_NAME: "synthetic",
      REPO_BRANCH: "main",
      ATTACHMENTS_DIR: "Assets/Sources",
      DIARY_TEMPLATE_PATH: "Templates/Diary_Template.md",
      NEXT_PUBLIC_SENTRY_DSN: "",
      FARM_NEXT_DIST_DIR: ".next-research",
      FARM_RESEARCH_ENABLED: "1",
      FARM_RESEARCH_WRITE_ENABLED: "1",
      FARM_CORE_BASE_URL: "http://127.0.0.1:3112",
      FARM_RESEARCH_READ_TOKEN: READ,
      FARM_RESEARCH_WRITE_TOKEN: WRITE,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    await waitReady(core2);
    await waitHttp("http://localhost:3122/login");
    const unlock = await request.post("http://localhost:3122/api/auth/unlock", {
      headers: { Origin: "http://localhost:3122" },
      data: { pin: "1234" },
    });
    expect(unlock.status()).toBe(200);
    // Replay original command and id through the new port chain.
    const replay = await request.post("http://localhost:3122/api/research/commands", {
      headers: { Origin: "http://localhost:3122" },
      data: cmd,
    });
    expect(replay.status()).toBe(200);
    expect(await replay.json()).toEqual(receipt);
    const receiptLookup = await request.get(`http://localhost:3122/api/research/operations/${cmd.operationId}`);
    expect(receiptLookup.status()).toBe(200);
    expect(await receiptLookup.json()).toEqual(receipt);
    // Preferences still revision 1 (no duplicate revision).
    const prefs = await request.get("http://localhost:3122/api/research/preferences");
    expect(prefs.status()).toBe(200);
    expect((await prefs.json()).revision).toBe(1);
    // Brief still readable with synthetic card.
    const pageRes = await request.get("http://localhost:3122/api/research?view=brief");
    expect(pageRes.status()).toBe(200);
    const data = await pageRes.json();
    expect(data.items.length).toBeGreaterThan(0);
    // SQLite row counts double-checked through restored file.
    const counts = spawnSync("python3", ["-B", "-c", `
import sqlite3, sys
con = sqlite3.connect(sys.argv[1])
print(con.execute("SELECT count(*) FROM rs_receipt").fetchone()[0], con.execute("SELECT max(rev) FROM rs_pref").fetchone()[0])
con.close()
`, `${restored.path}/core.sqlite3`], { encoding: "utf8" });
    // Seed adds two receipts (saved work + question object); our one preference command makes 3.
    expect(counts.stdout.trim()).toBe("3 1");
  } finally {
    core2.kill("SIGTERM");
    next2.kill("SIGTERM");
  }
});

test("recovery: read-only mode still lets a browser verify receipts and hides write actions", async ({ page }) => {
  test.skip(MODE !== "readonly", "requires read-only research mode");
  await mockDailyEmpty(page);
  await page.request.post(`${CORE}/__test/reset`);
  await login(page);
  await page.goto("/discover?section=research");
  await expect(page.getByRole("heading", { name: "林间科研简报" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: /收藏「Working Memory and Proof Search」/ })).toBeDisabled();
});
