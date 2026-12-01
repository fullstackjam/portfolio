import { describe, it, expect, vi } from 'vitest';
import {
  DAILY_RATE_LIMIT,
  GLOBAL_DAILY_RATE_LIMIT,
  GLOBAL_RATE_LIMIT_SHARDS,
  MAX_MESSAGE_LENGTH,
  validateMessage,
  isAllowedOrigin,
  rateLimitKey,
  globalRateLimitKey,
  checkAndConsumeRateLimit,
} from '../src/lib/chat-guard';

describe('validateMessage', () => {
  it('accepts a valid trimmed message', () => {
    expect(validateMessage('  hello world  ')).toEqual({ ok: true, message: 'hello world' });
  });

  it('rejects empty or non-string input', () => {
    expect(validateMessage('')).toEqual({ ok: false, status: 400, error: 'message required' });
    expect(validateMessage('   ')).toEqual({ ok: false, status: 400, error: 'message required' });
    expect(validateMessage(123)).toEqual({ ok: false, status: 400, error: 'message required' });
    expect(validateMessage(undefined)).toEqual({ ok: false, status: 400, error: 'message required' });
  });

  it('rejects messages exceeding MAX_MESSAGE_LENGTH', () => {
    const exact = 'a'.repeat(MAX_MESSAGE_LENGTH);
    expect(validateMessage(exact)).toEqual({ ok: true, message: exact });

    const tooLong = 'a'.repeat(MAX_MESSAGE_LENGTH + 1);
    expect(validateMessage(tooLong)).toEqual({
      ok: false,
      status: 400,
      error: `message too long (max ${MAX_MESSAGE_LENGTH} chars)`,
    });
  });
});

describe('isAllowedOrigin', () => {
  it('allows matching Origin header', () => {
    const req = new Request('https://fullstackjam.com/api/chat', {
      method: 'POST',
      headers: { Origin: 'https://fullstackjam.com' },
    });
    expect(isAllowedOrigin(req)).toBe(true);
  });

  it('allows matching localhost Origin in local preview', () => {
    const req = new Request('http://localhost:8787/api/chat', {
      method: 'POST',
      headers: { Origin: 'http://localhost:8787' },
    });
    expect(isAllowedOrigin(req)).toBe(true);
  });

  it('rejects cross-origin Origin header', () => {
    const req = new Request('https://fullstackjam.com/api/chat', {
      method: 'POST',
      headers: { Origin: 'https://evil.example' },
    });
    expect(isAllowedOrigin(req)).toBe(false);
  });

  it('falls back to matching Referer when Origin is absent', () => {
    const req = new Request('https://fullstackjam.com/api/chat', {
      method: 'POST',
      headers: { Referer: 'https://fullstackjam.com/resume' },
    });
    expect(isAllowedOrigin(req)).toBe(true);
  });

  it('rejects requests with neither Origin nor matching Referer', () => {
    const bare = new Request('https://fullstackjam.com/api/chat', { method: 'POST' });
    expect(isAllowedOrigin(bare)).toBe(false);

    const badRef = new Request('https://fullstackjam.com/api/chat', {
      method: 'POST',
      headers: { Referer: 'https://evil.example/page' },
    });
    expect(isAllowedOrigin(badRef)).toBe(false);
  });
});

describe('rateLimitKey', () => {
  it('scopes key to UTC calendar day and IP', () => {
    const d = new Date('2026-12-01T23:59:59Z');
    expect(rateLimitKey('203.0.113.5', d)).toBe('rl:2026-12-01:203.0.113.5');
  });

  it('builds a UTC calendar day global rate limit shard key', () => {
    const d = new Date('2026-12-01T23:59:59Z');
    expect(globalRateLimitKey(d, 0)).toBe('rl:global:2026-12-01:0');
    expect(globalRateLimitKey(d, 2)).toBe('rl:global:2026-12-01:2');
  });
});

function mockRateKV(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    get: vi.fn(async (k: string) => store.get(k) ?? null),
    put: vi.fn(async (k: string, v: string) => { store.set(k, v); }),
  } as any;
}

describe('checkAndConsumeRateLimit', () => {
  const now = new Date('2026-12-01T12:00:00Z');

  it('allows requests under both IP and global limits and increments IP plus one global shard', async () => {
    const kv = mockRateKV();
    const res = await checkAndConsumeRateLimit(kv, '1.2.3.4', now);
    expect(res).toEqual({ allowed: true });
    expect(kv.store.get('rl:2026-12-01:1.2.3.4')).toBe('1');
    const shardValues = Array.from({ length: GLOBAL_RATE_LIMIT_SHARDS }, (_, i) =>
      Number(kv.store.get(globalRateLimitKey(now, i)) ?? '0'),
    );
    expect(shardValues.reduce((a, b) => a + b, 0)).toBe(1);
  });

  it('rejects when per-IP limit is reached without incrementing global counter', async () => {
    const kv = mockRateKV({
      'rl:2026-12-01:1.2.3.4': String(DAILY_RATE_LIMIT),
      [globalRateLimitKey(now, 0)]: '20',
    });
    const res = await checkAndConsumeRateLimit(kv, '1.2.3.4', now);
    expect(res).toEqual({ allowed: false, scope: 'ip' });
    expect(kv.put).not.toHaveBeenCalled();
  });

  it('rejects when the sum across global shards reaches GLOBAL_DAILY_RATE_LIMIT', async () => {
    const half = Math.floor(GLOBAL_DAILY_RATE_LIMIT / 2);
    const kv = mockRateKV({
      [globalRateLimitKey(now, 0)]: String(half),
      [globalRateLimitKey(now, 1)]: String(GLOBAL_DAILY_RATE_LIMIT - half),
    });
    const res = await checkAndConsumeRateLimit(kv, '5.6.7.8', now);
    expect(res).toEqual({ allowed: false, scope: 'global' });
    expect(kv.put).not.toHaveBeenCalled();
  });

  it('fails open without throwing when KV put hits 1-write/sec contention', async () => {
    const kv = mockRateKV();
    kv.put.mockRejectedValue(new Error('KV PUT failed: 429 Too Many Requests'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const res = await checkAndConsumeRateLimit(kv, '9.9.9.9', now);
      expect(res).toEqual({ allowed: true });
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });
});
