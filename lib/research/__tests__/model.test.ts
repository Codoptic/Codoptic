import { beforeEach, describe, expect, it, vi } from 'vitest';
import { extractUrl } from '@/lib/agent/freerouter/client';
import { liveSearchAndRead } from '../model';
import { PageBlocked } from '../pageReader';

vi.mock('@/lib/agent/freerouter/client', () => ({
  extractUrl: vi.fn(async () => ({ title: 'From FreeRouter', content: 'Extracted text.', published_time: null })),
  freeRouterConfigured: () => true,
}));

/** What the site answers. The real fetch would look the name up. */
let answer: (url: string) => Promise<Response>;
vi.mock('@/lib/code-space/runtime/mcp/ssrf', () => ({ createPinnedFetch: () => (url: string) => answer(url) }));

const PAGE = 'https://a.test/page';

beforeEach(() => {
  vi.mocked(extractUrl).mockClear();
});

describe('research page reads', () => {
  it('does not fall back to FreeRouter for a page the site refuses', async () => {
    answer = async (url) => (url.endsWith('/robots.txt') ? new Response('', { status: 404 }) : new Response('no', { status: 403 }));
    await expect(liveSearchAndRead().read(PAGE)).rejects.toBeInstanceOf(PageBlocked);
    expect(extractUrl).not.toHaveBeenCalled();
  });

  it('uses FreeRouter extract when the plain fetch fails for another reason', async () => {
    answer = async () => {
      throw new TypeError('network down');
    };
    const page = await liveSearchAndRead().read(PAGE);
    expect(page.text).toBe('Extracted text.');
    expect(extractUrl).toHaveBeenCalledTimes(1);
  });
});
