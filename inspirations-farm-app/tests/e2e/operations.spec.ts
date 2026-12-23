import { randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";

const ORIGIN = "http://localhost:3100";
const UPSTASH = "http://127.0.0.1:3101";

async function login(request: import("@playwright/test").APIRequestContext) {
  await request.post(`${UPSTASH}/__reset`);
  const response = await request.post("/api/auth/unlock", {
    headers: { Origin: ORIGIN },
    data: { pin: "1234" },
  });
  expect(response.status()).toBe(200);
}

test("operations create, duplicate, conflict and delete on isolated vault", async ({ request }) => {
  await login(request);
  const operationId = randomUUID();
  const created = await request.post("/api/operations", {
    headers: { Origin: ORIGIN },
    data: {
      operationId,
      kind: "createInspiration",
      targetDate: null,
      targetId: null,
      baseRevision: null,
      payload: { content: "S2 e2e fixture", priority: "p2", tags: ["e2e"] },
    },
  });
  expect(created.status()).toBe(200);
  const createdBody = await created.json();
  expect(createdBody.state).toBe("committed");
  expect(createdBody.result.id).toMatch(/^\d{4}-\d{2}-\d{2}-\d{6}$/);

  const duplicate = await request.post("/api/operations", {
    headers: { Origin: ORIGIN },
    data: {
      operationId,
      kind: "createInspiration",
      targetDate: null,
      targetId: null,
      baseRevision: null,
      payload: { content: "S2 e2e fixture", priority: "p2", tags: ["e2e"] },
    },
  });
  expect(duplicate.status()).toBe(200);
  expect((await duplicate.json()).state).toBe("duplicate");

  const conflict = await request.post("/api/operations", {
    headers: { Origin: ORIGIN },
    data: {
      operationId,
      kind: "createInspiration",
      targetDate: null,
      targetId: null,
      baseRevision: null,
      payload: { content: "different content", priority: "p2", tags: ["e2e"] },
    },
  });
  expect(conflict.status()).toBe(409);
  expect((await conflict.json()).code).toBe("OPERATION_ID_CONFLICT");

  const invalidDate = await request.post("/api/operations", {
    headers: { Origin: ORIGIN },
    data: {
      operationId: randomUUID(),
      kind: "createDaily",
      targetDate: "2026-02-30",
      targetId: null,
      baseRevision: null,
      payload: {},
    },
  });
  expect(invalidDate.status()).toBe(400);
  expect((await invalidDate.json()).code).toBe("INVALID_DATE");

  const deleted = await request.post("/api/operations", {
    headers: { Origin: ORIGIN },
    data: {
      operationId: randomUUID(),
      kind: "deleteInspiration",
      targetDate: null,
      targetId: createdBody.result.id,
      baseRevision: createdBody.result.sha,
      payload: {},
    },
  });
  expect(deleted.status()).toBe(200);
  expect((await deleted.json()).state).toBe("committed");
});

test("legacy mutation endpoints are rejected", async ({ request }) => {
  await login(request);
  for (const [method, url] of [
    ["post", "/api/daily"],
    ["put", "/api/daily"],
    ["post", "/api/github"],
    ["delete", "/api/github"],
    ["post", "/api/attachment"],
  ] as const) {
    const response = await request[method](url, {
      headers: { Origin: ORIGIN },
      data: { date: "2026-07-01" },
    });
    expect([404, 405, 410]).toContain(response.status());
  }
});
