import { describe, it, expect } from 'vitest';
import { applySecurityHeaders, SECURITY_HEADERS } from '../src/lib/security-headers';
import { buildSitemapXml } from '../src/lib/sitemap';

describe('applySecurityHeaders', () => {
  it('adds standard security headers without clobbering existing headers or body', async () => {
    const original = new Response('hello', {
      status: 201,
      headers: { 'Content-Type': 'text/plain', 'X-Custom': 'keep' },
    });
    const secured = applySecurityHeaders(original);
    expect(secured.status).toBe(201);
    expect(secured.headers.get('Content-Type')).toBe('text/plain');
    expect(secured.headers.get('X-Custom')).toBe('keep');
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
      expect(secured.headers.get(k)).toBe(v);
    }
    expect(await secured.text()).toBe('hello');
  });
});

describe('buildSitemapXml', () => {
  it('produces valid urlset XML for all canonical paths', () => {
    const xml = buildSitemapXml(new URL('https://fullstackjam.com'), ['/', '/resume']);
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<loc>https://fullstackjam.com/</loc>');
    expect(xml).toContain('<loc>https://fullstackjam.com/resume</loc>');
    expect(xml).toContain('</urlset>');
  });
});
