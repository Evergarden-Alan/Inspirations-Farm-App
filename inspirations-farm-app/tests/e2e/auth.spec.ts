import { test, expect } from "@playwright/test";

const ORIGIN = "http://localhost:3100";
const UPSTASH = "http://127.0.0.1:3101";
const GITHUB_PROXY = "http://127.0.0.1:3102";

test.beforeEach(async ({ request }) => {
  await request.post(`${UPSTASH}/__reset`);
  await request.post(`${GITHUB_PROXY}/__reset`);
});

test("unauthenticated workspace and APIs expose no private data", async ({ page, request }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login\?returnTo=%2F$/);
  await expect(page.getByPlaceholder("农场密钥")).toBeVisible();
  await expect(page.getByText("Render fixture")).toHaveCount(0);

  for (const path of ["/api/daily?date=2026-01-01", "/api/github", "/api/attachment?file=x.png"]) {
    const response = await request.get(path);
    expect(response.status()).toBe(401);
    expect(await response.text()).not.toContain("Render fixture");
    expect(response.headers()["cache-control"]).toContain("private, no-store");
  }

  const pageResponse = await request.get("/", { maxRedirects: 0 });
  expect(pageResponse.status()).toBe(307);
  expect(pageResponse.headers()["location"]).toContain("/login?returnTo=%2F");
  expect(pageResponse.headers()["cache-control"]).toContain("private, no-store");
  expect(pageResponse.headers()["x-content-type-options"]).toBe("nosniff");
  expect(pageResponse.headers()["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  expect(pageResponse.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");

  const rscResponse = await request.get("/", { headers: { RSC: "1" }, maxRedirects: 0 });
  expect([307, 303]).toContain(rscResponse.status());
  expect(await rscResponse.text()).not.toContain("Render fixture");

  const githubStats = await request.get(`${GITHUB_PROXY}/__stats`);
  expect(await githubStats.json()).toEqual({ count: 0 });
});

test("unlock sets cookie attributes and logout clears the session", async ({ request, page }) => {
  const unlock = await request.post("/api/auth/unlock", {
    headers: { Origin: ORIGIN },
    data: { pin: "1234", returnTo: "/inspirations?tab=open" },
  });
  expect(unlock.status()).toBe(200);
  const setCookie = unlock.headers()["set-cookie"] ?? "";
  expect(setCookie).toContain("farm_session=");
  expect(setCookie).toContain("HttpOnly");
  expect(setCookie).toContain("Secure");
  expect(setCookie).toMatch(/samesite=lax/i);
  expect(setCookie).toContain("Path=/");
  expect(setCookie).toContain("Max-Age=604800");

  const authorized = await request.get("/api/daily?date=2026-01-01");
  expect(authorized.status()).toBe(200);
  const githubStats = await request.get(`${GITHUB_PROXY}/__stats`);
  expect((await githubStats.json()).count).toBeGreaterThan(0);

  const logout = await request.post("/api/auth/logout", {
    headers: { Origin: ORIGIN },
    maxRedirects: 0,
  });
  expect(logout.status()).toBe(303);
  expect(logout.headers()["location"]).toBe("/login");
  const afterLogout = await request.get("/api/daily?date=2026-01-01");
  expect(afterLogout.status()).toBe(401);

  await page.goto("/login?returnTo=/inspirations");
  await page.getByPlaceholder("农场密钥").fill("1234");
  await page.getByRole("button", { name: "进入农场" }).click();
  await expect(page).toHaveURL(`${ORIGIN}/inspirations`);
  await page.getByRole("button", { name: "退出" }).click();
  await expect(page).toHaveURL(`${ORIGIN}/login`);
  await page.goto("/inspirations");
  await expect(page).toHaveURL(/\/login\?returnTo=%2Finspirations$/);
});

test("same-origin checks reject cross-site unlock and mutations", async ({ request }) => {
  const forged = await request.get("/api/daily?date=2026-01-01", {
    headers: { Cookie: "farm_session=forged.token" },
  });
  expect(forged.status()).toBe(401);

  const crossUnlock = await request.post("/api/auth/unlock", {
    headers: { Origin: "http://evil.example" },
    data: { pin: "1234" },
  });
  expect(crossUnlock.status()).toBe(403);

  const missingOrigin = await request.post("/api/auth/unlock", { data: { pin: "1234" } });
  expect(missingOrigin.status()).toBe(403);

  const unlock = await request.post("/api/auth/unlock", {
    headers: { Origin: ORIGIN },
    data: { pin: "1234" },
  });
  expect(unlock.status()).toBe(200);

  const crossMutation = await request.post("/api/operations", {
    headers: { Origin: "http://evil.example" },
    data: {
      operationId: "38a7ac32-800e-4ac3-b328-9610214c2565",
      kind: "createDaily",
      targetDate: "2026-07-01",
      targetId: null,
      baseRevision: null,
      payload: {},
    },
  });
  expect(crossMutation.status()).toBe(403);
});

test("login rate limiter enforces 5 IP failures, 10 global failures and fail-closed 503", async ({ request }) => {
  for (let index = 0; index < 5; index += 1) {
    const response = await request.post("/api/auth/unlock", {
      headers: { Origin: ORIGIN, "X-Forwarded-For": "203.0.113.10" },
      data: { pin: "9999" },
    });
    expect(response.status()).toBe(401);
  }
  const blockedIp = await request.post("/api/auth/unlock", {
    headers: { Origin: ORIGIN, "X-Forwarded-For": "203.0.113.10" },
    data: { pin: "1234" },
  });
  expect(blockedIp.status()).toBe(429);
  expect(Number(blockedIp.headers()["retry-after"])).toBeGreaterThan(0);

  await request.post(`${UPSTASH}/__reset`);
  for (let index = 0; index < 10; index += 1) {
    const response = await request.post("/api/auth/unlock", {
      headers: { Origin: ORIGIN, "X-Forwarded-For": `198.51.100.${index + 1}` },
      data: { pin: "9999" },
    });
    expect(response.status()).toBe(401);
  }
  const blockedGlobal = await request.post("/api/auth/unlock", {
    headers: { Origin: ORIGIN, "X-Forwarded-For": "198.51.100.200" },
    data: { pin: "1234" },
  });
  expect(blockedGlobal.status()).toBe(429);

  await request.post(`${UPSTASH}/__reset`);
  await request.post(`${UPSTASH}/__fail`, { data: { fail: true } });
  const unavailable = await request.post("/api/auth/unlock", {
    headers: { Origin: ORIGIN },
    data: { pin: "1234" },
  });
  expect(unavailable.status()).toBe(503);
  await request.post(`${UPSTASH}/__reset`);
});
