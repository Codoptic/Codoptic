// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { GET } from '../route';

describe('/api/code-space/sandbox', () => {
  it('says whether the shell sandbox is on, without running a command', async () => {
    const answer = await GET();
    expect(answer.status).toBe(200);
    const body = await answer.json() as { summary?: string; active?: boolean; mode?: string };
    expect(body.summary).toMatch(/sandbox/i);
    expect(typeof body.active).toBe('boolean');
    expect(['on', 'strict', 'off']).toContain(body.mode);
  });
});
