import { describe, expect, it } from 'vitest';
import { renderedFontFindings } from '../renderedFonts';

describe('rendered fonts: what the render really drew', () => {
  it('reports a heading font that the render substituted for the one the theme asked for', () => {
    const pdf = Buffer.from('%PDF-1.4 /BaseFont/BAAAAA+FrankRuhlHofshi-Bold /BaseFont/CAAAAA+LiberationSans');
    const findings = renderedFontFindings(pdf, ['Georgia', 'Arial']);
    expect(findings.map((f) => f.requested)).toEqual(['Georgia']);
    expect(findings[0]?.found).toContain('FrankRuhlHofshi');
  });

  it('accepts a face that the render drew as itself or as its metric-compatible stand-in', () => {
    const pdf = Buffer.from('%PDF-1.4 /BaseFont/AAAAAA+Georgia-Bold /BaseFont/BBBBBB+LiberationSans');
    expect(renderedFontFindings(pdf, ['Georgia', 'Arial'])).toEqual([]);
  });
});
