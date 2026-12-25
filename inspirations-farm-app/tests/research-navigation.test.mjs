import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  researchAvailability,
  resolveDiscoverSection,
  workspaceCapabilities,
  sectionHref,
} from "../src/lib/research-availability.ts";
import { workspaceNav } from "../src/components/app-shell/navigation-config.ts";

test("availability matrix keeps original navigation and defaults", () => {
  const off = researchAvailability({ feedEnabled: false, researchEnabled: false });
  assert.deepEqual(off, { feed: false, research: false, researchRead: false, researchWrite: false, discoverEnabled: false });
  assert.deepEqual(workspaceNav(off.discoverEnabled).map((x) => x.href), ["/", "/inspirations", "/jottings"]);
  assert.equal(resolveDiscoverSection(off, null), null);

  const researchOnly = researchAvailability({ feedEnabled: false, researchEnabled: true, researchRead: true, researchWrite: true });
  assert.equal(researchOnly.discoverEnabled, true);
  assert.equal(researchOnly.feed, false);
  assert.equal(researchOnly.researchRead, true);
  assert.equal(researchOnly.researchWrite, true);
  assert.equal(researchOnly.research, true);
  assert.deepEqual(workspaceNav(researchOnly.discoverEnabled).map((x) => x.href), ["/", "/discover", "/inspirations", "/jottings"]);
  assert.equal(resolveDiscoverSection(researchOnly, null), "research");
  assert.equal(resolveDiscoverSection(researchOnly, "research"), "research");

  const both = researchAvailability({ feedEnabled: true, researchEnabled: true, researchRead: true, researchWrite: false });
  assert.equal(both.discoverEnabled, true);
  assert.equal(both.feed, true);
  assert.equal(resolveDiscoverSection(both, null), "jobs");
  assert.equal(resolveDiscoverSection(both, "research"), "research");
  assert.equal(resolveDiscoverSection(both, "jobs"), "jobs");
  // Write capability is independent of feed writes.
  assert.equal(both.researchWrite, false);
});

test("read-only flags come from server booleans only and never send secrets", () => {
  const caps = workspaceCapabilities({
    FARM_FEED_ENABLED: "1",
    FARM_FEED_WRITE_ENABLED: "1",
    FARM_CORE_BASE_URL: "http://127.0.0.1:1",
    FARM_FEED_READ_TOKEN: "r",
    FARM_FEED_WRITE_TOKEN: "w",
    FARM_RESEARCH_ENABLED: "1",
    FARM_RESEARCH_WRITE_ENABLED: "0",
    FARM_RESEARCH_READ_TOKEN: "r2",
  });
  assert.deepEqual(caps, {
    feedEnabled: true, feedWriteEnabled: true,
    researchEnabled: true, researchReadable: true, researchWritable: false,
  });
  assert.ok(!JSON.stringify(caps).includes("r2"));
  assert.ok(!JSON.stringify(caps).includes("token"));
  const researchNoReadToken = workspaceCapabilities({
    FARM_RESEARCH_ENABLED: "1", FARM_CORE_BASE_URL: "http://127.0.0.1:1",
  });
  assert.equal(researchNoReadToken.researchReadable, false);
});

test("section links carry only whitelisted params and no fifth navigation entry", () => {
  assert.equal(sectionHref("research", {}), "/discover?section=research");
  assert.equal(sectionHref("jobs", {}), "/discover");
  assert.equal(sectionHref("jobs", { view: "saved", section: "research", evil: "1" }), "/discover?view=saved");
  assert.equal(sectionHref("research", { view: "brief", wid: "w", vid: "v", oid: "o", section: "jobs" }),
    "/discover?view=brief&oid=o&wid=w&vid=v&section=research");
  assert.equal(sectionHref("research", { q: "x".repeat(2000) }).length <= 512, true);
});

test("navigation config still exposes four destinations at most and no fifth entry", () => {
  for (const enabled of [false, true]) {
    const nav = workspaceNav(enabled);
    assert.ok(nav.length === (enabled ? 4 : 3));
    assert.equal(nav.filter((x) => x.href === "/discover").length, enabled ? 1 : 0);
    assert.equal(nav.some((x) => x.label.includes("科研")), false);
  }
  const shell = readFileSync(new URL("../src/components/app-shell/workspace-shell.tsx", import.meta.url), "utf8");
  assert.match(shell, /workspaceCapabilities|researchReadable/);
});

test("disabled deep link renders unavailable without write traffic", () => {
  const off = researchAvailability({ feedEnabled: false, researchEnabled: false });
  assert.equal(resolveDiscoverSection(off, "research"), null);
  assert.equal(off.researchWrite, false);
  assert.equal(resolveDiscoverSection({ ...off, feed: true, discoverEnabled: true }, "research"), null);
});

test("feed pending notice stays visible outside the jobs section", async () => {
  const { feedPendingNoticeVisible } = await import("../src/features/discover/pending-visibility.ts");
  assert.equal(feedPendingNoticeVisible("/", null), true);
  assert.equal(feedPendingNoticeVisible("/discover", null), false);
  assert.equal(feedPendingNoticeVisible("/discover", "jobs"), false);
  assert.equal(feedPendingNoticeVisible("/discover", "research"), true);
});
