import { describe, expect, it } from 'vitest';
import nextConfig from '../../../next.config.mjs';

/** The page itself may frame only its own origin and blob: files (the PDF preview, the graph view). A card can't navigate out. */
describe('the page frame policy (next.config.mjs)', () => {
  it('limits what the page frames to its own origin and blob files', async () => {
    const rules = await (nextConfig as { headers: () => Promise<Array<{ headers: Array<{ key: string; value: string }> }>> }).headers();
    const csp = rules.flatMap((r) => r.headers).find((h) => h.key === 'Content-Security-Policy')?.value ?? '';
    expect(csp).toContain("frame-src 'self' blob:");
    expect(csp).toContain("frame-ancestors 'self'");
  });
});
