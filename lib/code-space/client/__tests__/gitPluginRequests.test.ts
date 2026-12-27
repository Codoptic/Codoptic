import { describe, expect, it } from 'vitest';
import { addMarketplacePlugin, applyPluginUpdate, checkPluginUpdate, previewGitPlugin } from '../toolServersRequests';

// F: the git plugin requests send the address and an optional ref; the commit is what the person installs or applies.

function recorder(reply: unknown) {
  const sent: Array<{ url: string; body: unknown }> = [];
  const fetcher = (async (input: RequestInfo | URL, init?: { body?: unknown }) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body ?? 'null')) });
    return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as never;
  return { sent, fetcher };
}

describe('git plugin requests', () => {
  it('a look-up sends the address and the branch or tag, and returns the previewed commit', async () => {
    const { sent, fetcher } = recorder({ commit: 'a'.repeat(40), preview: { name: 'docs' } });
    const outcome = await previewGitPlugin('https://example.test/p.git', 'main', fetcher);
    expect(sent[0]?.body).toEqual({ action: 'preview', url: 'https://example.test/p.git', ref: 'main' });
    expect(outcome.ok && outcome.value.commit).toBe('a'.repeat(40));
  });

  it('a marketplace entry is added at the commit its listing was read at, with its folder', async () => {
    const { sent, fetcher } = recorder({ name: 'lint' });
    await addMarketplacePlugin('https://example.test/m.git', 'b'.repeat(40), undefined, './plugins/lint', fetcher);
    expect(sent[0]?.body).toEqual({ action: 'marketplace-add', url: 'https://example.test/m.git', commit: 'b'.repeat(40), source: './plugins/lint' });
  });

  it('a check names only the plugin, and an apply names the checked commit', async () => {
    const { sent, fetcher } = recorder({ commit: 'c'.repeat(40), diff: {}, warnings: [] });
    await checkPluginUpdate('docs', fetcher);
    await applyPluginUpdate('docs', 'c'.repeat(40), fetcher);
    expect(sent[0]?.body).toEqual({ action: 'check', plugin: 'docs' });
    expect(sent[1]?.body).toEqual({ action: 'apply', plugin: 'docs', commit: 'c'.repeat(40) });
  });
});
