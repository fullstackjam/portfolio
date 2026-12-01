import { describe, it, expect } from 'vitest';
import {
  MAX_MESSAGE_LENGTH,
  validateMessage,
  isAllowedOrigin,
  rateLimitKey,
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
});
