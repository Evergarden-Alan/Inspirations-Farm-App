export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_IP_LIMIT = 5;
export const LOGIN_GLOBAL_LIMIT = 10;
const GLOBAL_KEY = "auth:login:fail:global";

const RESERVE_SCRIPT = `
-- inspirations-farm-reserve
local ipCount = tonumber(redis.call('GET', KEYS[1]) or '0')
local globalCount = tonumber(redis.call('GET', KEYS[2]) or '0')
local windowMs = tonumber(ARGV[1])
local ipLimit = tonumber(ARGV[2])
local globalLimit = tonumber(ARGV[3])
if ipCount >= ipLimit or globalCount >= globalLimit then
  local ipTtl = redis.call('PTTL', KEYS[1])
  local globalTtl = redis.call('PTTL', KEYS[2])
  if ipTtl < 0 then ipTtl = 0 end
  if globalTtl < 0 then globalTtl = 0 end
  if ipTtl > globalTtl then return {0, ipTtl} else return {0, globalTtl} end
end
local ipNew = redis.call('INCR', KEYS[1])
if ipNew == 1 then redis.call('PEXPIRE', KEYS[1], windowMs) end
local globalNew = redis.call('INCR', KEYS[2])
if globalNew == 1 then redis.call('PEXPIRE', KEYS[2], windowMs) end
return {1, 0}
`;

const RELEASE_SCRIPT = `
-- inspirations-farm-release
local ipCount = tonumber(redis.call('GET', KEYS[1]) or '0')
if ipCount > 0 then redis.call('DECR', KEYS[1]) end
local globalCount = tonumber(redis.call('GET', KEYS[2]) or '0')
if globalCount > 0 then redis.call('DECR', KEYS[2]) end
return 1
`;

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
    if (!entry || typeof entry !== "object" || "error" in entry || !("result" in entry)) {
      throw new RateLimitUnavailableError("Rate limit store command failed");
    }
    return (entry as { result?: unknown }).result;
  });
}

function ipKey(ip: string): string {
  return `auth:login:fail:ip:${ip}`;
}

async function evalCommand(
  script: string,
  keys: string[],
  args: number[],
  fetchImpl: FetchLike,
  config: UpstashConfig,
): Promise<unknown> {
  const results = await pipeline(
    [["EVAL", script, keys.length, ...keys, ...args]],
    fetchImpl,
    config,
  );
  if (results.length !== 1) {
    throw new RateLimitUnavailableError("Rate limit store returned incomplete result");
  }
  return results[0];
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
  const result = await evalCommand(
    RESERVE_SCRIPT,
    [ipKey(ip), GLOBAL_KEY],
    [LOGIN_WINDOW_MS, LOGIN_IP_LIMIT, LOGIN_GLOBAL_LIMIT],
    fetchImpl,
    config,
  );
  if (!Array.isArray(result) || result.length !== 2) {
    throw new RateLimitUnavailableError("Rate limit store returned malformed reservation");
  }
  const [allowedRaw, ttlRaw] = result;
  if (
    (allowedRaw !== 0 && allowedRaw !== 1) ||
    typeof ttlRaw !== "number" ||
    !Number.isFinite(ttlRaw) ||
    ttlRaw < 0
  ) {
    throw new RateLimitUnavailableError("Rate limit store returned invalid reservation");
  }
  if (allowedRaw === 1) return { allowed: true, retryAfterSeconds: 0 };
  return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(ttlRaw / 1000)) };
}

export async function releaseLoginAttempt(
  ip: string,
  options: { fetchImpl?: FetchLike; env?: NodeJS.ProcessEnv } = {},
): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const config = readConfig(options.env ?? process.env);
  const result = await evalCommand(
    RELEASE_SCRIPT,
    [ipKey(ip), GLOBAL_KEY],
    [],
    fetchImpl,
    config,
  );
  if (result !== 1) {
    throw new RateLimitUnavailableError("Rate limit store returned invalid release result");
  }
}
