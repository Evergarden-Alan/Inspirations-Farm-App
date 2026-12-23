import test from "node:test";
import assert from "node:assert/strict";

import {
  LOGIN_GLOBAL_LIMIT,
  LOGIN_IP_LIMIT,
  LOGIN_WINDOW_MS,
  RateLimitUnavailableError,
  releaseLoginAttempt,
  reserveLoginAttempt,
} from "../src/lib/login-rate-limit.ts";

const env = {
  UPSTASH_REDIS_REST_URL: "https://upstash.invalid",
  UPSTASH_REDIS_REST_TOKEN: "test-token",
};

function responseWith(result) {
  return new Response(JSON.stringify(result), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function createScriptedFetch(responses) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (responses.length === 0) throw new Error("unexpected fetch");
    return responses.shift();
  };
  return { calls, fetchImpl };
}

function createAtomicFetch(initialIps = {}, initialGlobal = 0) {
  const store = new Map();
  for (const [ip, value] of Object.entries(initialIps)) {
    store.set(`auth:login:fail:ip:${ip}`, { value, expiresAt: Date.now() + 60000 });
  }
  if (initialGlobal > 0) {
    store.set("auth:login:fail:global", { value: initialGlobal, expiresAt: Date.now() + 60000 });
  }
  const calls = [];

  function current(key) {
    const entry = store.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      store.delete(key);
      return null;
    }
    return entry;
  }

  function increment(key, windowMs) {
    const entry = current(key) ?? { value: 0, expiresAt: null };
    entry.value += 1;
    if (entry.value === 1) entry.expiresAt = Date.now() + windowMs;
    store.set(key, entry);
    return entry.value;
  }

  function decrement(key) {
    const entry = current(key);
    if (!entry || entry.value <= 0) return entry ? entry.value : 0;
    entry.value -= 1;
    store.set(key, entry);
    return entry.value;
  }

  function ttl(key) {
    const entry = current(key);
    if (!entry || entry.expiresAt === null) return 0;
    return Math.max(0, entry.expiresAt - Date.now());
  }

  const fetchImpl = async (url, init) => {
    const commands = JSON.parse(init.body);
    calls.push({ url, commands });
    await new Promise((resolve) => setTimeout(resolve, 1));
    const results = commands.map((command) => {
      const name = String(command[0]).toUpperCase();
      if (name === "EVAL") {
        const script = String(command[1]);
        const numKeys = Number(command[2]);
        const keys = command.slice(3, 3 + numKeys).map(String);
        const args = command.slice(3 + numKeys).map(Number);
        if (script.includes("inspirations-farm-reserve")) {
          const ipCount = current(keys[0])?.value ?? 0;
          const globalCount = current(keys[1])?.value ?? 0;
          const [windowMs, ipLimit, globalLimit] = args;
          if (ipCount >= ipLimit || globalCount >= globalLimit) {
            return { result: [0, Math.max(ttl(keys[0]), ttl(keys[1]))] };
          }
          increment(keys[0], windowMs);
          increment(keys[1], windowMs);
          return { result: [1, 0] };
        }
        if (script.includes("inspirations-farm-release")) {
          decrement(keys[0]);
          decrement(keys[1]);
          return { result: 1 };
        }
        return { error: "unsupported script" };
      }
      const key = String(command[1]);
      if (name === "GET") return { result: current(key)?.value ?? null };
      if (name === "PTTL") {
        const entry = current(key);
        if (!entry) return { result: -2 };
        return { result: entry.expiresAt === null ? -1 : ttl(key) };
      }
      if (name === "INCR") return { result: increment(key, 900000) };
      if (name === "DECR") return { result: decrement(key) };
      if (name === "PEXPIRE") return { result: 1 };
      return { error: "unsupported command" };
    });
    return responseWith(results);
  };

  return { store, calls, fetchImpl };
}

test("constants match the approved login limits", () => {
  assert.equal(LOGIN_WINDOW_MS, 15 * 60 * 1000);
  assert.equal(LOGIN_IP_LIMIT, 5);
  assert.equal(LOGIN_GLOBAL_LIMIT, 10);
});

test("missing Upstash configuration fails closed", async () => {
  await assert.rejects(
    () => reserveLoginAttempt("203.0.113.10", { env: {} }),
    (error) => error instanceof RateLimitUnavailableError,
  );
});

test("a blocked IP returns retryAfter from one atomic reservation command", async () => {
  const { calls, fetchImpl } = createScriptedFetch([
    responseWith([{ result: [0, 60000] }]),
  ]);
  const reservation = await reserveLoginAttempt("203.0.113.10", { env, fetchImpl });
  assert.deepEqual(reservation, { allowed: false, retryAfterSeconds: 60 });
  assert.equal(calls.length, 1);
  const [command] = calls[0].body;
  assert.equal(command[0], "EVAL");
  assert.equal(command[2], 2);
  assert.deepEqual(command.slice(3, 5), [
    "auth:login:fail:ip:203.0.113.10",
    "auth:login:fail:global",
  ]);
  assert.deepEqual(command.slice(5), [LOGIN_WINDOW_MS, LOGIN_IP_LIMIT, LOGIN_GLOBAL_LIMIT]);
  assert.match(command[1], /inspirations-farm-reserve/);
});

test("an allowed reservation is one atomic command and global limit blocks fresh IPs", async () => {
  const allowed = createScriptedFetch([responseWith([{ result: [1, 0] }])]);
  assert.deepEqual(
    await reserveLoginAttempt("203.0.113.12", { env, fetchImpl: allowed.fetchImpl }),
    { allowed: true, retryAfterSeconds: 0 },
  );
  assert.equal(allowed.calls.length, 1);
  assert.equal(allowed.calls[0].body.length, 1);

  const blocked = createAtomicFetch({}, 10);
  const reservation = await reserveLoginAttempt("203.0.113.13", { env, fetchImpl: blocked.fetchImpl });
  assert.equal(reservation.allowed, false);
  assert.ok(reservation.retryAfterSeconds > 0);
});

test("concurrent reservations never exceed the IP failure cap", async () => {
  const fake = createAtomicFetch();
  const results = await Promise.all(
    Array.from({ length: 6 }, () =>
      reserveLoginAttempt("203.0.113.50", { env, fetchImpl: fake.fetchImpl }),
    ),
  );
  assert.equal(results.filter((item) => item.allowed).length, 5);
  assert.equal(results.filter((item) => !item.allowed).length, 1);
  assert.equal(fake.store.get("auth:login:fail:ip:203.0.113.50").value, 5);
});

test("concurrent reservations never exceed the global failure cap", async () => {
  const fake = createAtomicFetch();
  const results = await Promise.all(
    Array.from({ length: 11 }, (_, index) =>
      reserveLoginAttempt(`203.0.113.${100 + index}`, { env, fetchImpl: fake.fetchImpl }),
    ),
  );
  assert.equal(results.filter((item) => item.allowed).length, 10);
  assert.equal(results.filter((item) => !item.allowed).length, 1);
  assert.equal(fake.store.get("auth:login:fail:global").value, 10);
});

test("store errors and malformed successful responses fail closed", async () => {
  const failing = async () => new Response("down", { status: 503 });
  await assert.rejects(
    () => reserveLoginAttempt("203.0.113.13", { env, fetchImpl: failing }),
    (error) => error instanceof RateLimitUnavailableError,
  );

  const malformedPayloads = [
    [],
    [{}],
    [{ result: null }],
    [{ result: [1] }],
    [{ result: ["1", 0] }],
    [{ result: [1, "0"] }],
    [{ result: [2, 0] }],
    [{ result: [0, -1] }],
    [{ error: "bad command" }],
  ];
  for (const payload of malformedPayloads) {
    const { fetchImpl } = createScriptedFetch([
      responseWith(payload),
      responseWith(payload),
    ]);
    await assert.rejects(
      () => reserveLoginAttempt("203.0.113.61", { env, fetchImpl }),
      (error) => error instanceof RateLimitUnavailableError,
      `expected fail-closed for ${JSON.stringify(payload)}`,
    );
  }
});

test("release decrements counters via one atomic script and validates its response", async () => {
  const fake = createAtomicFetch({ "203.0.113.14": 2 }, 3);
  await releaseLoginAttempt("203.0.113.14", { env, fetchImpl: fake.fetchImpl });
  assert.equal(fake.store.get("auth:login:fail:ip:203.0.113.14").value, 1);
  assert.equal(fake.store.get("auth:login:fail:global").value, 2);
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].commands[0][0], "EVAL");
  assert.match(fake.calls[0].commands[0][1], /inspirations-farm-release/);

  const malformed = createScriptedFetch([responseWith([])]);
  await assert.rejects(
    () => releaseLoginAttempt("203.0.113.14", { env, fetchImpl: malformed.fetchImpl }),
    (error) => error instanceof RateLimitUnavailableError,
  );
});
