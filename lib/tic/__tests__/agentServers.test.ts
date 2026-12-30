import { describe, expect, it } from 'vitest';
import { blankAgent } from '../agents/agentFile';
import { setAgentServers } from '../agents/agentActions';
import { firstTic, listTics, setTicAgent } from '../store';
import { useStateDir } from './adversary-harness';

useStateDir();

describe('choosing the servers an agent may use', () => {
  it('names only servers already on the list', async () => {
    const id = (await firstTic()).id;
    const { name: _n, ...rest } = blankAgent({ name: 'Reader', purpose: 'Reads mail', instructions: 'Read the mail.', starts: ['asked'] });
    await setTicAgent(id, { ...rest, paused: true });
    await expect(setAgentServers(id, ['invoice-tools'], ['other-server'])).resolves.toMatchObject({ ok: false });
    expect((await listTics()).find((item) => item.id === id)?.agent?.servers).toEqual([]);
    await expect(setAgentServers(id, ['invoice-tools'], ['invoice-tools'])).resolves.toEqual({ ok: true });
    const after = (await listTics()).find((item) => item.id === id)?.agent;
    expect(after?.servers).toEqual(['invoice-tools']);
    expect(after?.paused).toBe(true);
  });
});
