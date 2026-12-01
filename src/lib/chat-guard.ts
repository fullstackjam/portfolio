export const MAX_MESSAGE_LENGTH = 500;
export const UPSTREAM_TIMEOUT_MS = 15_000;
export const DAILY_RATE_LIMIT = 20;
export const RATE_LIMIT_TTL_SECONDS = 90_000; // 25h — covers full UTC day with buffer

export type MessageValidation =
  | { ok: true; message: string }
  | { ok: false; status: 400; error: string };

export function validateMessage(raw: unknown): MessageValidation {
  if (typeof raw !== 'string') {
    return { ok: false, status: 400, error: 'message required' };
  }
  const message = raw.trim();
  if (!message) {
    return { ok: false, status: 400, error: 'message required' };
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    return {
      ok: false,
      status: 400,
      error: `message too long (max ${MAX_MESSAGE_LENGTH} chars)`,
    };
  }
  return { ok: true, message };
}

export function isAllowedOrigin(request: Request): boolean {
  let expectedOrigin: string;
  try {
    expectedOrigin = new URL(request.url).origin;
  } catch {
    return false;
  }

  const origin = request.headers.get('Origin');
  if (origin) {
    return origin === expectedOrigin;
  }

  const referer = request.headers.get('Referer');
  if (referer) {
    try {
      return new URL(referer).origin === expectedOrigin;
    } catch {
      return false;
    }
  }

  return false;
}

export function rateLimitKey(ip: string, now: Date = new Date()): string {
  const day = now.toISOString().slice(0, 10);
  return `rl:${day}:${ip}`;
}
