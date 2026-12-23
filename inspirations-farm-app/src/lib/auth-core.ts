import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE_NAME = "farm_session";
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
export const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: "lax" as const,
  path: "/",
  maxAge: SESSION_TTL_SECONDS,
};

export class AuthConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthConfigError";
  }
}

export interface SessionPayload {
  iat: number;
  exp: number;
  nonce: string;
  version: number;
}

export interface AuthConfig {
  secret: string;
  version: number;
}

export function readAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  const secret = env.AUTH_SECRET ?? "";
  if (Buffer.byteLength(secret, "utf8") < 32) {
    throw new AuthConfigError("AUTH_SECRET must be at least 32 bytes");
  }
  const version = Number(env.AUTH_SESSION_VERSION ?? "1");
  if (!Number.isInteger(version) || version < 1) {
    throw new AuthConfigError("AUTH_SESSION_VERSION must be a positive integer");
  }
  return { secret, version };
}

function sign(data: string, secret: string): string {
  return createHmac("sha256", secret).update(data).digest("base64url");
}

export function createSessionToken(
  nowSeconds: number = Math.floor(Date.now() / 1000),
  config: AuthConfig = readAuthConfig(),
): string {
  const payload: SessionPayload = {
    iat: nowSeconds,
    exp: nowSeconds + SESSION_TTL_SECONDS,
    nonce: randomBytes(16).toString("base64url"),
    version: config.version,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${encoded}.${sign(encoded, config.secret)}`;
}

export function verifySessionToken(
  token: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
  config: AuthConfig = readAuthConfig(),
): SessionPayload | null {
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, providedSignature] = parts;
  const expectedSignature = sign(encoded, config.secret);
  const provided = Buffer.from(providedSignature, "utf8");
  const expected = Buffer.from(expectedSignature, "utf8");
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const payload = parsed as Partial<SessionPayload>;
  if (
    !Number.isInteger(payload.iat) ||
    !Number.isInteger(payload.exp) ||
    typeof payload.nonce !== "string" ||
    payload.nonce.length < 16 ||
    !Number.isInteger(payload.version)
  ) {
    return null;
  }
  if (payload.version !== config.version) return null;
  if (payload.exp !== payload.iat! + SESSION_TTL_SECONDS) return null;
  if (payload.exp! <= nowSeconds) return null;
  if (payload.iat! > nowSeconds + 60) return null;
  return {
    iat: payload.iat!,
    exp: payload.exp!,
    nonce: payload.nonce,
    version: payload.version,
  };
}

export function isValidPinFormat(value: unknown): value is string {
  return typeof value === "string" && /^\d{4,6}$/.test(value);
}

export function pinMatches(provided: unknown, expected: string | undefined): boolean {
  if (!isValidPinFormat(provided) || !isValidPinFormat(expected)) return false;
  const left = Buffer.from(provided, "utf8");
  const right = Buffer.from(expected, "utf8");
  if (left.length !== right.length) {
    timingSafeEqual(left, left);
    return false;
  }
  return timingSafeEqual(left, right);
}

const MAX_RETURN_TO_LENGTH = 256;

export function sanitizeReturnTo(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_RETURN_TO_LENGTH) return "/";
  if (!value.startsWith("/") || value.startsWith("//")) return "/";
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return "/";
  let decoded = value;
  for (let index = 0; index < 3; index += 1) {
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      return "/";
    }
    if (decoded.includes("\\") || /[\u0000-\u001f\u007f]/.test(decoded) || decoded.startsWith("//")) {
      return "/";
    }
  }
  try {
    const parsed = new URL(value, "https://app.invalid");
    if (parsed.origin !== "https://app.invalid") return "/";
  } catch {
    return "/";
  }
  if (value.startsWith("/login") || value.startsWith("/api/")) return "/";
  return value;
}

export function isSameOrigin(origin: string | null, expectedOrigin: string): boolean {
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(expectedOrigin).origin;
  } catch {
    return false;
  }
}

export function encodeRedirectPath(value: string): string {
  const parsed = new URL(value, "https://app.invalid");
  if (parsed.origin !== "https://app.invalid") return "/";
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

export function resolveClientIp(
  headers: { realIp?: string | null; forwardedFor?: string | null },
  env: NodeJS.ProcessEnv = process.env,
): string {
  const trustProxy = env.VERCEL === "1" || env.TRUST_PROXY_IP_HEADERS === "1";
  if (!trustProxy) return "unknown";
  const realIp = headers.realIp?.trim();
  if (realIp) return realIp;
  const forwarded = headers.forwardedFor?.split(",")[0]?.trim();
  return forwarded || "unknown";
}
