import { describe, expect, it } from 'vitest';
import { MAX_RESULT_IMAGES, MAX_OUTPUT_BYTES, MAX_RESULT_LINKS, renderCallContent } from '../mcp/output';

// M8: structured content, pictures and resource links reach the model, within limits. A link is named, never opened.

describe('renderCallContent', () => {
  it('keeps text and adds structured content as JSON', () => {
    const out = renderCallContent([{ type: 'text', text: 'Found 2 pages' }], { pages: 2 });
    expect(out.text).toBe('Found 2 pages\nStructured result: {"pages":2}');
    expect(out.images).toEqual([]);
  });

  it('passes a supported picture through and names an unsupported one', () => {
    const out = renderCallContent([
      { type: 'image', mimeType: 'image/png', data: 'AAAA' },
      { type: 'image', mimeType: 'image/svg+xml', data: '<svg/>' },
    ]);
    expect(out.images).toEqual([{ mediaType: 'image/png', data: 'AAAA' }]);
    expect(out.text).toContain('[picture image/png attached]');
    expect(out.text).toContain('[picture image/svg+xml not shown');
  });

  it('caps the number of pictures and the size of each', () => {
    const many = Array.from({ length: MAX_RESULT_IMAGES + 2 }, () => ({ type: 'image', mimeType: 'image/png', data: 'AA' }));
    expect(renderCallContent(many).images).toHaveLength(MAX_RESULT_IMAGES);
    const big = renderCallContent([{ type: 'image', mimeType: 'image/png', data: 'A'.repeat(1_500_000) }]);
    expect(big.images).toEqual([]);
  });

  it('names a resource link without opening it', () => {
    const out = renderCallContent([{ type: 'resource_link', uri: 'https://example.test/doc', name: 'Doc' }]);
    expect(out.text).toBe('[resource link https://example.test/doc (Doc): not opened]');
  });

  it('gives the person each resource link with its address and name, and caps how many', () => {
    const out = renderCallContent([{ type: 'resource_link', uri: 'https://example.test/doc', name: 'Doc' }]);
    expect(out.links).toEqual([{ uri: 'https://example.test/doc', name: 'Doc' }]);
    const many = Array.from({ length: MAX_RESULT_LINKS + 3 }, (_, i) => ({ type: 'resource_link', uri: `https://example.test/${i}`, name: `n${i}` }));
    expect(renderCallContent(many).links).toHaveLength(MAX_RESULT_LINKS);
    expect(renderCallContent([{ type: 'text', text: 'plain' }]).links).toEqual([]);
  });

  it('caps the whole text like any other output', () => {
    const out = renderCallContent([{ type: 'text', text: 'x'.repeat(MAX_OUTPUT_BYTES * 2) }]);
    expect(out.truncated).toBe(true);
    expect(out.originalBytes).toBeGreaterThan(MAX_OUTPUT_BYTES);
  });
});
