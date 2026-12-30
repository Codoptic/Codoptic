import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ResizeHandle } from '../ResizeHandle';

// The handle is one pixel wide. It stays a keyboard stop, and its pointer target is 24px across, centred on the line.
describe('ResizeHandle', () => {
  it('keeps a 24px pointer target around its 1px line', () => {
    const html = renderToStaticMarkup(<ResizeHandle label="Width of the conversation list" width={280} min={200} max={480} usual={280} grows="right" onChange={() => {}} />);
    expect(html).toContain('before:-left-3');
    expect(html).toContain('before:w-6');
    expect(html).not.toContain('before:w-3 ');
  });
});
