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

function createFakeFetch(responses) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (responses.length === 0) throw new Error("unexpected fetch");
    return responses.shift();
  };
  return { calls, fetchImpl };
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

test("a blocked IP returns retryAfter from the stored window and does not increment", async () => {
  const { calls, fetchImpl } = createFakeFetch([
    responseWith([{ result: "5" }, { result: 60000 }, { result: "2" }, { result: 30000 }]),
  ]);
  const reservation = await reserveLoginAttempt("203.0.113.10", { env, fetchImpl });
  assert.deepEqual(reservation, { allowed: false, retryAfterSeconds: 60 });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body[0], ["GET", "auth:login:fail:ip:203.0.113.10"]);
});

test("global limit blocks a fresh IP and an allowed attempt increments both counters", async () => {
  const blocked = createFakeFetch([
    responseWith([{ result: null }, { result: -2 }, { result: "10" }, { result: 120000 }]),
  ]);
  assert.deepEqual(
    await reserveLoginAttempt("203.0.113.11", { env, fetchImpl: blocked.fetchImpl }),
    { allowed: false, retryAfterSeconds: 120 },
  );

  const allowed = createFakeFetch([
    responseWith([{ result: null }, { result: -2 }, { result: "1" }, { result: 5000 }]),
    responseWith([{ result: "1" }, { result: "1" }, { result: "2" }, { result: "1" }]),
  ]);
  assert.deepEqual(
    await reserveLoginAttempt("203.0.113.12", { env, fetchImpl: allowed.fetchImpl }),
    { allowed: true, retryAfterSeconds: 0 },
  );
  assert.deepEqual(allowed.calls[1].body, [
    ["INCR", "auth:login:fail:ip:203.0.113.12"],
    ["PEXPIRE", "auth:login:fail:ip:203.0.113.12", LOGIN_WINDOW_MS],
    ["INCR", "auth:login:fail:global"],
    ["PEXPIRE", "auth:login:fail:global", LOGIN_WINDOW_MS],
  ]);
});

test("store errors and malformed payloads fail closed; release decrements both keys", async () => {
  const failing = async () => new Response("down", { status: 503 });
  await assert.rejects(
    () => reserveLoginAttempt("203.0.113.13", { env, fetchImpl: failing }),
    (error) => error instanceof RateLimitUnavailableError,
  );

  const { calls, fetchImpl } = createFakeFetch([
    responseWith([{ result: "0" }, { result: "0" }]),
  ]);
  await releaseLoginAttempt("203.0.113.13", { env, fetchImpl });
  assert.deepEqual(calls[0].body, [
    ["DECR", "auth:login:fail:ip:203.0.113.13"],
    ["DECR", "auth:login:fail:global"],
  ]);
});
