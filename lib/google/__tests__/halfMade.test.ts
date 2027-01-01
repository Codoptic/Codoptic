/**
 * A5: making a file is one step, so a failed build or upload leaves nothing half-made. A 500 on the upload is not told as "HTTP 500"
 * but as "not known", with the place to look (Drive), and the upload is sent once by Codoptic.
 */
import { describe, expect, it } from 'vitest';
import { googleTools } from '../../tic/connectors/google';
import type { ToolContext } from '../../tic/tool';
import { fakeSecrets, TODAYS_STORED_FORM } from './standIn';

const ctx: ToolContext = { ticId: 'code', via: 'mac' };

describe('a file that fails while it is made', () => {
  it('a 500 on the upload says it is not known, names Drive, and is sent once', async () => {
    const calls: string[] = [];
    const fetchImpl = async (url: string | URL | Request) => {
      const u = String(url);
      calls.push(u);
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (u.startsWith('https://oauth2.googleapis.com/token')) return json({ access_token: 'token-from-fake', expires_in: 3600 });
      if (u.includes('/upload/drive/v3/files')) return new Response('boom', { status: 500 });
      return json({});
    };
    const tool = googleTools(true, { fetch: fetchImpl as unknown as typeof fetch, secrets: fakeSecrets({ ...TODAYS_STORED_FORM }), timeoutMs: 5_000 }, { files: true }).find((t) => t.spec.name === 'make_doc');
    if (!tool) throw new Error('make_doc is not offered');
    const out = await tool.run({ title: 'Plan', paragraphs: ['Hi'] }, ctx);
    expect(out.failed).toBe(true);
    expect(out.text).toContain('It is not known whether Google did this');
    expect(out.text).toContain('Drive');
    expect(out.text).not.toContain('HTTP 500');
    expect(calls.filter((u) => u.includes('/upload/drive/v3/files'))).toHaveLength(1);
  });
});
