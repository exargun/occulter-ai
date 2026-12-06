import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { SECURITY_HEADERS, CONTENT_SECURITY_POLICY } from '../security/http-headers.ts';
import { renderHeadersFile } from '../security/headers-file.ts';

describe('en-tetes HTTP de securite', () => {
  it('public/_headers est strictement aligne sur la constante partagee', () => {
    const onDisk = readFileSync('public/_headers', 'utf8').replace(/\r\n/g, '\n');
    expect(onDisk).toBe(renderHeadersFile());
  });

  it("la CSP interdit tout reseau sortant et toute execution inline", () => {
    expect(CONTENT_SECURITY_POLICY).toContain("connect-src 'none'");
    expect(CONTENT_SECURITY_POLICY).toContain("script-src 'self'");
    expect(CONTENT_SECURITY_POLICY).toContain("style-src 'self'");
    expect(CONTENT_SECURITY_POLICY).not.toContain('unsafe-inline');
    expect(CONTENT_SECURITY_POLICY).not.toContain("'unsafe-eval'");
    expect(CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'");
    expect(CONTENT_SECURITY_POLICY).toContain("base-uri 'none'");
    expect(CONTENT_SECURITY_POLICY).toContain("object-src 'none'");
  });

  it('coupe les capteurs et le ciblage publicitaire', () => {
    const pp = SECURITY_HEADERS['Permissions-Policy'] ?? '';
    for (const feature of ['camera', 'microphone', 'geolocation', 'interest-cohort']) {
      expect(pp).toContain(`${feature}=()`);
    }
  });
});
