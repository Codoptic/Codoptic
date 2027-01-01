import { describe, expect, it } from 'vitest';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

/** The page itself may frame only its own origin and blob: files (the PDF preview, the graph view). A card can't navigate out. */
type Headers = () => Promise<Array<{ headers: Array<{ key: string; value: string }> }>>;

describe('the page frame policy (next.config.mjs)', () => {
  it('limits what the page frames to its own origin and blob files', async () => {
    // A computed address: the config is plain .mjs with no type declarations, so a static import fails the type check (TS7016).
    const configFile = pathToFileURL(path.resolve(__dirname, '../../../next.config.mjs')).href;
    const config = (await import(/* @vite-ignore */ configFile)) as { default: { headers: Headers } };
    const rules = await config.default.headers();
    const csp = rules.flatMap((r) => r.headers).find((h) => h.key === 'Content-Security-Policy')?.value ?? '';
    expect(csp).toContain("frame-src 'self' blob:");
    expect(csp).toContain("frame-ancestors 'self'");
  });
});
