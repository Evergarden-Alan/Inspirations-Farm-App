export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_IP_LIMIT = 5;
export const LOGIN_GLOBAL_LIMIT = 10;
const GLOBAL_KEY = "auth:login:fail:global";

export class RateLimitUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RateLimitUnavailableError";
  }
}

type FetchLike = typeof fetch;
type RedisCommand = Array<string | number>;

interface UpstashConfig {
  url: string;
  token: string;
}

function readConfig(env: NodeJS.ProcessEnv): UpstashConfig {
  const url = env.UPSTASH_REDIS_REST_URL?.replace(/\/+$/, "");
  const token = env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new RateLimitUnavailableError("Login rate limit store is not configured");
  return { url, token };
}

async function pipeline(
  commands: RedisCommand[],
  fetchImpl: FetchLike,
  config: UpstashConfig,
): Promise<unknown[]> {
  let response: Response;
  try {
    response = await fetchImpl(`${config.url}/pipeline`, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(commands),
      cache: "no-store",
      signal: AbortSignal.timeout(2000),
    });
  } catch (error) {
    throw new RateLimitUnavailableError(error instanceof Error ? error.message : "Rate limit store unreachable");
  }
  if (!response.ok) throw new RateLimitUnavailableError(`Rate limit store HTTP ${response.status}`);
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new RateLimitUnavailableError("Rate limit store returned invalid JSON");
  }
  if (!Array.isArray(payload)) throw new RateLimitUnavailableError("Rate limit store returned invalid payload");
  return payload.map((entry) => {
    if (!entry || typeof entry !== "object" || "error" in entry) {
      throw new RateLimitUnavailableError("Rate limit store command failed");
    }
    return (entry as { result?: unknown }).result;
  });
}

function ipKey(ip: string): string {
  return `auth:login:fail:ip:${ip}`;
}

function numberOrZero(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

export interface LoginAttemptReservation {
  allowed: boolean;
  retryAfterSeconds: number;
}

export async function reserveLoginAttempt(
  ip: string,
  options: { fetchImpl?: FetchLike; env?: NodeJS.ProcessEnv } = {},
): Promise<LoginAttemptReservation> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const config = readConfig(options.env ?? process.env);
  const ipCountKey = ipKey(ip);
  const [rawIpCount, rawIpTtl, rawGlobalCount, rawGlobalTtl] = await pipeline(
    [
      ["GET", ipCountKey],
      ["PTTL", ipCountKey],
      ["GET", GLOBAL_KEY],
      ["PTTL", GLOBAL_KEY],
    ],
    fetchImpl,
    config,
  );
  const ipCount = numberOrZero(rawIpCount);
  const globalCount = numberOrZero(rawGlobalCount);
  if (ipCount >= LOGIN_IP_LIMIT || globalCount >= LOGIN_GLOBAL_LIMIT) {
    const ttlMs = Math.max(numberOrZero(rawIpTtl), numberOrZero(rawGlobalTtl));
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(ttlMs / 1000)) };
  }
  await pipeline(
    [
      ["INCR", ipCountKey],
      ["PEXPIRE", ipCountKey, LOGIN_WINDOW_MS],
      ["INCR", GLOBAL_KEY],
      ["PEXPIRE", GLOBAL_KEY, LOGIN_WINDOW_MS],
    ],
    fetchImpl,
    config,
  );
  return { allowed: true, retryAfterSeconds: 0 };
}

export async function releaseLoginAttempt(
  ip: string,
  options: { fetchImpl?: FetchLike; env?: NodeJS.ProcessEnv } = {},
): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const config = readConfig(options.env ?? process.env);
  await pipeline(
    [
      ["DECR", ipKey(ip)],
      ["DECR", GLOBAL_KEY],
    ],
    fetchImpl,
    config,
  );
}
