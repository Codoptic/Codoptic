/** A scheduled agent run is offered only its listed tools and the basics, and a call to any other is refused. */
import { describe, expect, it } from 'vitest';
import { blankAgent } from '../agents/agentFile';
import { agentToolLimit, AGENT_BASIC_TOOLS } from '../agents/toolLimit';
import { runTic } from '../loop';
import { inOccurrence } from '../agents/occurrence';

/** The agent's own routine, as the scheduler runs it. Only that routine is limited to the agent's tools. */
const OWN_ROUTINE = 'routine_reader';
import { firstTic, readThread, setTicAgent } from '../store';
import { call, clock, makeTool, Run, scripted, standardTools, turn, useStateDir } from './adversary-harness';

useStateDir();

const agent = (tools: string[]) => {
  const { name: _n, ...rest } = blankAgent({ name: 'Reader', purpose: 'Reads mail', instructions: 'Read the mail.', tools, starts: ['asked'] });
  return { ...rest, paused: false, routineIds: [OWN_ROUTINE] };
};

describe('which tools a scheduled agent run is offered', () => {
  it('a Tic without an agent keeps every tool, in every run', async () => {
    const id = (await firstTic()).id;
    const allowed = await agentToolLimit(id, 'routine');
    expect(allowed('file_write')).toBe(true);
  });

  it('an agent run gets its listed tools and the basics, and no other', async () => {
    const id = (await firstTic()).id;
    await setTicAgent(id, agent(['mail_search']));
    const allowed = await inOccurrence(Date.now(), () => agentToolLimit(id, 'routine'), OWN_ROUTINE);
    expect(allowed('mail_search')).toBe(true);
    for (const basic of AGENT_BASIC_TOOLS) expect(allowed(basic)).toBe(true);
    expect(allowed('file_write')).toBe(false);
    expect(allowed('mail_send')).toBe(false);
  });

  it('an agent run may also use the tools of the servers it names, and of no other', async () => {
    const id = (await firstTic()).id;
    const { name: _n, ...rest } = blankAgent({ name: 'Reader', purpose: 'Reads mail', instructions: 'Read the mail.', tools: [], servers: ['invoice-tools'], starts: ['asked'] });
    await setTicAgent(id, { ...rest, paused: false, routineIds: [OWN_ROUTINE] });
    const allowed = await inOccurrence(Date.now(), () => agentToolLimit(id, 'routine'), OWN_ROUTINE);
    expect(allowed('mcp__invoice-tools__list_invoices')).toBe(true);
    expect(allowed('mcp__other-server__list_invoices')).toBe(false);
  });

  it('a server’s tools are matched by its exact name, not by a prefix of it', async () => {
    const id = (await firstTic()).id;
    const { name: _n, ...rest } = blankAgent({ name: 'Reader', purpose: 'Reads mail', instructions: 'Read the mail.', tools: [], servers: ['a'], starts: ['asked'] });
    await setTicAgent(id, { ...rest, paused: false, routineIds: [OWN_ROUTINE] });
    const allowed = await inOccurrence(Date.now(), () => agentToolLimit(id, 'routine'), OWN_ROUTINE);
    expect(allowed('mcp__a__list')).toBe(true);
    expect(allowed('mcp__ab__list')).toBe(false);
    expect(allowed('mcp__a-b__list')).toBe(false);
    expect(allowed('mcp__a__b__list')).toBe(false);
  });

  it('a person chat turn is not limited by the agent', async () => {
    const id = (await firstTic()).id;
    await setTicAgent(id, agent(['mail_search']));
    expect((await agentToolLimit(id, 'phone'))('file_write')).toBe(true);
  });

  it('the model is not offered an unlisted tool, and a call to it is refused without running', async () => {
    const id = (await firstTic()).id;
    await setTicAgent(id, agent(['mail_search']));
    const runs: Run[] = [];
    const tools = [...standardTools(runs), makeTool('file_write', 'change', runs)];
    const { model, seen } = scripted([turn('', [call('c1', 'file_write', { path: '/x' })]), turn('Done.')]);
    const t = clock();
    await inOccurrence(t.now(), () => runTic(id, { text: 'Read the mail', via: 'routine' }, { tools, model, now: t.now }), OWN_ROUTINE);
    const offered = seen[0]!.tools.map((spec) => spec.name);
    expect(offered).toContain('mail_search');
    expect(offered).not.toContain('file_write');
    expect(runs.some((run) => run.tool === 'file_write')).toBe(false);
    const refusal = (await readThread(id)).find((entry) => entry.toolName === 'file_write' || /no tool called file_write/.test(entry.text ?? ''));
    expect(refusal).toBeDefined();
  });
});
