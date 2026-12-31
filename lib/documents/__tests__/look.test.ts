import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { lookAtPicture, lookFindings } from '../look';

/** A white page of the given size with black rectangles, given as [x, y, w, h] fractions of the page. */
function page(rects: [number, number, number, number][], w = 400, h = 300): Buffer {
  const png = new PNG({ width: w, height: h });
  png.data.fill(255);
  for (const [fx, fy, fw, fh] of rects) {
    for (let y = Math.floor(fy * h); y < Math.floor((fy + fh) * h); y++)
      for (let x = Math.floor(fx * w); x < Math.floor((fx + fw) * w); x++) {
        const i = (y * w + x) * 4;
        png.data[i] = 0;
        png.data[i + 1] = 0;
        png.data[i + 2] = 0;
      }
  }
  return PNG.sync.write(png);
}

describe('look: measures drawn pages', () => {
  it('finds a lower area that is empty when the content sits in the top third', () => {
    const m = lookAtPicture(page([[0.08, 0.1, 0.5, 0.12]]));
    const findings = lookFindings(1, m, 'deck');
    expect(findings.map((f) => f.check)).toContain('empty-lower-area');
  });

  it('finds ink that runs to the left edge', () => {
    const m = lookAtPicture(page([[0, 0.2, 0.3, 0.4]]));
    expect(lookFindings(2, m, 'report').map((f) => f.check)).toContain('edge-run');
  });

  it('passes a page whose content fills the body', () => {
    const m = lookAtPicture(page([[0.08, 0.2, 0.84, 0.6]]));
    expect(lookFindings(2, m, 'deck')).toEqual([]);
  });

  it('reports a page with almost no ink as nearly empty', () => {
    const m = lookAtPicture(page([[0.5, 0.5, 0.01, 0.01]]));
    expect(lookFindings(3, m, 'report').map((f) => f.check)).toContain('nearly-empty');
  });
});

describe('look: text that touches or leaves the page', () => {
  it('flags ink on the top edge, where a headline is cut off', () => {
    const m = lookAtPicture(page([[0.1, 0, 0.6, 0.05]]));
    expect(lookFindings(1, m, 'poster').map((f) => f.check)).toContain('edge-clip');
  });

  it('flags ink on the bottom edge too', () => {
    const m = lookAtPicture(page([[0.1, 0.97, 0.6, 0.03]]));
    expect(lookFindings(1, m, 'poster').map((f) => f.check)).toContain('edge-clip');
  });

  it('finds a last page of a report that has only a few lines, and not a full one', () => {
    const few = lookAtPicture(page([[0.08, 0.1, 0.8, 0.05]]));
    expect(lookFindings(3, few, 'report', false, true).map((f) => f.check)).toContain('short-last-page');
    const full = lookAtPicture(page([[0.08, 0.1, 0.8, 0.7]]));
    expect(lookFindings(3, full, 'report', false, true).map((f) => f.check)).not.toContain('short-last-page');
    expect(lookFindings(2, few, 'report', false, false).map((f) => f.check)).not.toContain('short-last-page');
  });
});

describe('look: what a person would see at once', () => {
  it('says a page is more than half empty when its ink is in two small bands with a blank middle', () => {
    const m = lookAtPicture(page([[0.08, 0.05, 0.84, 0.06], [0.08, 0.86, 0.84, 0.04]]));
    expect(lookFindings(1, m, 'poster').map((f) => f.check)).toContain('half-empty');
  });

  it('does not call a full page half empty', () => {
    const m = lookAtPicture(page([[0.08, 0.05, 0.84, 0.2], [0.08, 0.3, 0.84, 0.3], [0.08, 0.65, 0.84, 0.25]]));
    expect(lookFindings(1, m, 'poster').map((f) => f.check)).not.toContain('half-empty');
  });

  it('finds text that runs to the top edge of a deck slide', () => {
    const m = lookAtPicture(page([[0.08, 0, 0.84, 0.04], [0.08, 0.4, 0.84, 0.2]]));
    expect(lookFindings(1, m, 'deck').map((f) => f.check)).toContain('edge-clip');
  });

  it('lets a full-bleed band reach the edge of a deck slide', () => {
    const m = lookAtPicture(page([[0, 0, 1, 1]]));
    expect(lookFindings(1, m, 'deck').map((f) => f.check)).not.toContain('edge-clip');
  });
});
