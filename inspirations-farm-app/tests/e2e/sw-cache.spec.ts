import { test, expect } from "@playwright/test";

test("production service worker auto-registers, removes legacy caches and serves only public offline page", async ({ page, context }) => {
  await page.goto("/offline.html");
  await page.evaluate(async () => {
    localStorage.setItem("app_pin", "1234");
    const legacy = await caches.open("inspirations-farm-v3");
    await legacy.put("/", new Response("<html>PRIVATE_LEGACY</html>", { headers: { "Content-Type": "text/html" } }));
    await legacy.put("/api/github", new Response("{\"private\":true}", { headers: { "Content-Type": "application/json" } }));
    await legacy.put("/inspirations", new Response("PRIVATE_RSC", { headers: { "Content-Type": "text/x-component" } }));
  });

  await page.goto("/login");
  await page.waitForFunction(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return Boolean(registration?.active && navigator.serviceWorker.controller);
  });

  const state = await page.evaluate(async () => {
    const names = await caches.keys();
    const paths: string[] = [];
    for (const name of names) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) paths.push(new URL(request.url).pathname);
    }
    return { names, paths };
  });
  expect(state.names).toContain("inspirations-farm-static-v4");
  expect(state.names).not.toContain("inspirations-farm-v3");
  expect(state.paths).not.toContain("/");
  expect(state.paths.some((path) => path.startsWith("/api/"))).toBe(false);
  expect(
    state.paths.every((path) =>
      path.startsWith("/_next/static/") ||
      ["/offline.html", "/icon.svg", "/manifest.webmanifest"].includes(path),
    ),
  ).toBe(true);

  expect(await page.evaluate(() => localStorage.getItem("app_pin"))).toBeNull();
  await context.setOffline(true);
  await page.goto("/inspirations");
  await expect(page.getByText("当前离线")).toBeVisible();
  expect(await page.content()).not.toContain("Render fixture");
  expect(await page.content()).not.toContain("PRIVATE_LEGACY");
  await context.setOffline(false);
});
