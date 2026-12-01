export const MAX_MESSAGE_LENGTH = 500;
export const UPSTREAM_TIMEOUT_MS = 15_000;
export const DAILY_RATE_LIMIT = 20;
export const GLOBAL_DAILY_RATE_LIMIT = 300;
export const GLOBAL_RATE_LIMIT_SHARDS = 4;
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

export function globalRateLimitKey(now: Date = new Date(), shard = 0): string {
  const day = now.toISOString().slice(0, 10);
  return `rl:global:${day}:${shard}`;
}

function shardForIp(ip: string): number {
  let h = 2166136261;
  for (let i = 0; i < ip.length; i++) {
    h ^= ip.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % GLOBAL_RATE_LIMIT_SHARDS;
}

export type RateLimitResult =
  | { allowed: true }
  | { allowed: false; scope: 'ip' | 'global' };

export async function checkAndConsumeRateLimit(
  kv: Pick<KVNamespace, 'get' | 'put'>,
  ip: string,
  now: Date = new Date(),
): Promise<RateLimitResult> {
  const ipKey = rateLimitKey(ip, now);
  const shardKeys = Array.from({ length: GLOBAL_RATE_LIMIT_SHARDS }, (_, i) =>
    globalRateLimitKey(now, i),
  );
  const [rawIp, ...rawShards] = await Promise.all([
    kv.get(ipKey),
    ...shardKeys.map((k) => kv.get(k)),
  ]);
  const ipCount = parseInt(rawIp ?? '0', 10) || 0;
  const shardCounts = rawShards.map((v) => parseInt(v ?? '0', 10) || 0);
  const globalCount = shardCounts.reduce((a, b) => a + b, 0);

  if (ipCount >= DAILY_RATE_LIMIT) {
    return { allowed: false, scope: 'ip' };
  }
  if (globalCount >= GLOBAL_DAILY_RATE_LIMIT) {
    return { allowed: false, scope: 'global' };
  }

  const shard = shardForIp(ip);
  const writes = await Promise.allSettled([
    kv.put(ipKey, String(ipCount + 1), { expirationTtl: RATE_LIMIT_TTL_SECONDS }),
    kv.put(shardKeys[shard], String(shardCounts[shard] + 1), { expirationTtl: RATE_LIMIT_TTL_SECONDS }),
  ]);
  for (const w of writes) {
    if (w.status === 'rejected') {
      console.warn(
        JSON.stringify({
          msg: 'chat_rate_limit_write_error',
          error: w.reason instanceof Error ? w.reason.message : String(w.reason),
        }),
      );
    }
  }
  return { allowed: true };
}
