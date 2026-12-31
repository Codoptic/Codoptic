/** Tic's questions to itself (the claim check, the goal check, the summary of older messages) use the quiet model: the same model, with nothing shown on the screen. */
import { describe, expect, it } from 'vitest';
import type { ChatWithToolsStreamEvent, ToolSpec } from '@/lib/agent/providers/types';
import type { TurnStream } from '@/lib/codesign/agent/loop';
import { runTic, type TicDeps } from '../loop';
import { firstTic, appendEntry } from '../store';
import { call, clock, makeTool, scripted, turn, useStateDir } from './adversary-harness';
import type { ToolContext } from '../tool';

useStateDir();

const REPORT: ToolSpec = { name: 'report_claims', description: 'Report claims.', inputSchema: { type: 'object', properties: {}, additionalProperties: true } };

async function drain(stream: AsyncIterable<ChatWithToolsStreamEvent>): Promise<ChatWithToolsStreamEvent[]> {
  const events: ChatWithToolsStreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

/** A recording model: every call is written down, and it answers with `reply`. */
function recorder(reply: () => ReturnType<typeof turn>) {
  const calls: { specs: string[]; private: boolean }[] = [];
  const model: TicDeps['model'] = async (_messages, specs, facts) => {
    calls.push({ specs: specs.map((spec) => spec.name), private: facts.private });
    return reply();
  };
  return { model, calls };
}

describe('the quiet model', () => {
  it('the turn uses its own model, and the claim check uses the quiet one', async () => {
    const tic = await firstTic();
    const t = clock();
    let ask: TurnStream | undefined;
    const tools = [makeTool('make_it', 'read', [], { outcome: (_input, context: ToolContext) => { ask = context.ask; return { text: 'made' }; } })];
    const turns = scripted([turn('', [call('a', 'make_it', {})]), turn('Made it.')]);
    const quiet = recorder(() => turn(''));
    await runTic(tic.id, { text: 'make it', via: 'phone' }, { tools, model: turns.model, quietModel: quiet.model, now: t.now });
    expect(turns.seen.some((s) => s.tools.some((spec) => spec.name === REPORT.name))).toBe(false);
    expect(ask).toBeDefined();
    await drain(ask!([{ role: 'user', content: 'check' }], [REPORT]));
    expect(quiet.calls).toEqual([{ specs: [REPORT.name], private: false }]);
    expect(turns.seen.every((s) => !s.tools.some((spec) => spec.name === REPORT.name))).toBe(true);
  });

  it('in a private conversation, the claim check on the quiet model still passes private: true', async () => {
    const tic = await firstTic();
    const t = clock();
    let ask: TurnStream | undefined;
    const tools = [makeTool('make_it', 'read', [], { outcome: (_input, context: ToolContext) => { ask = context.ask; return { text: 'made' }; } })];
    const turns = scripted([turn('', [call('a', 'make_it', {})]), turn('Made it.')]);
    const quiet = recorder(() => turn(''));
    await runTic(tic.id, { text: 'make it', via: 'phone', private: true }, { tools, model: turns.model, quietModel: quiet.model, now: t.now });
    await drain(ask!([{ role: 'user', content: 'check' }], [REPORT]));
    expect(quiet.calls).toEqual([{ specs: [REPORT.name], private: true }]);
  });

  it('the summary of older messages uses the quiet model, and the turn keeps its own', async () => {
    const tic = await firstTic();
    const t = clock();
    for (let i = 0; i < 300; i += 1) await appendEntry(tic.id, { role: 'you', text: `Earlier message ${i} ${'x'.repeat(400)}` });
    const tools = [makeTool('make_it', 'read', [])];
    const turns = recorder(() => turn('Done.'));
    const quiet = recorder(() => turn('Summary of the earlier messages.'));
    await runTic(tic.id, { text: 'carry on', via: 'phone' }, { tools, model: turns.model, quietModel: quiet.model, now: t.now });
    expect(quiet.calls.length).toBeGreaterThan(0);
    expect(turns.calls.every((c) => c.specs.includes('make_it'))).toBe(true);
  });
});
