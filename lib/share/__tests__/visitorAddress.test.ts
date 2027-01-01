import { describe, expect, it } from 'vitest';
import { visitorAddress } from '@/lib/share/visitor';

const SECRET = 's3cret-example-value-0123456789';
const edge = { 'cf-connecting-ip': '198.51.100.7' };

describe('F7 the visitor address: the Worker passes it only with the secret proof', () => {
  it('a Worker that sends the new header with the right proof: its address is used', () => {
    expect(visitorAddress({ headers: { ...edge, 'x-codoptic-visitor': '203.0.113.9', 'x-codoptic-visitor-proof': SECRET } }, SECRET)).toBe('203.0.113.9');
  });
  it('a header without the proof (or with a wrong one) is the client\'s word and is ignored', () => {
    expect(visitorAddress({ headers: { ...edge, 'x-codoptic-visitor': '203.0.113.9' } }, SECRET)).toBe('198.51.100.7');
    expect(visitorAddress({ headers: { ...edge, 'x-codoptic-visitor': '203.0.113.9', 'x-codoptic-visitor-proof': 'guess' } }, SECRET)).toBe('198.51.100.7');
  });
  it('with no secret set on this Mac, the new header is never trusted', () => {
    expect(visitorAddress({ headers: { ...edge, 'x-codoptic-visitor': '203.0.113.9', 'x-codoptic-visitor-proof': SECRET } }, undefined)).toBe('198.51.100.7');
  });
  it('a junk value under a right proof falls back to the edge header', () => {
    expect(visitorAddress({ headers: { ...edge, 'x-codoptic-visitor': '203.0.113.9 ; drop', 'x-codoptic-visitor-proof': SECRET } }, SECRET)).toBe('198.51.100.7');
  });
  it('an old Worker, which sends only the edge header, keeps working as before', () => {
    expect(visitorAddress({ headers: edge }, SECRET)).toBe('198.51.100.7');
    expect(visitorAddress({ headers: {} }, SECRET)).toBe('unknown');
  });
});
