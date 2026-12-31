/** A Tic tool's claim check asks the same model the turn uses: private when the conversation is, so only the model on this Mac. */
import { describe, expect, it, vi } from 'vitest';
import type { ChatWithToolsStreamEvent, ToolSpec } from '@/lib/agent/providers/types';
import type { TurnStream } from '@/lib/codesign/agent/loop';
import { askFrom, runTic, type TicDeps } from '../loop';
import { NoLocalModel, ticModel } from '../model';
import { firstTic } from '../store';
import { call, clock, makeTool, scripted, turn, useStateDir } from './adversary-harness';
import type { ToolContext } from '../tool';
import { makeDocumentTicTool } from '@/lib/documents/ticTool';
import { tempDir } from '@/lib/documents/__tests__/fixtures';

useStateDir();

const REPORT: ToolSpec = { name: 'report_claims', description: 'Report claims.', inputSchema: { type: 'object', properties: {}, additionalProperties: true } };

async function drain(stream: AsyncIterable<ChatWithToolsStreamEvent>): Promise<ChatWithToolsStreamEvent[]> {
  const events: ChatWithToolsStreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

/** Runs a turn in which a read-only tool keeps the `ask` it was given, and returns that `ask` after the turn is over. */
async function askFromATurn(privateChat: boolean, model: TicDeps['model']): Promise<TurnStream> {
  const tic = await firstTic();
  const t = clock();
  let ask: TurnStream | undefined;
  const tools = [makeTool('make_it', 'read', [], { outcome: (_input, context: ToolContext) => { ask = context.ask; return { text: 'made' }; } })];
  const turns = scripted([turn('', [call('a', 'make_it', {})]), turn('Made it.')]);
  const routed: TicDeps['model'] = (messages, specs, facts, signal) => (specs.some((spec) => spec.name === REPORT.name) ? model(messages, specs, facts, signal) : turns.model(messages, specs, facts, signal));
  await runTic(tic.id, { text: 'make the letter', via: 'phone', ...(privateChat ? { private: true } : {}) }, { tools, model: routed, now: t.now });
  expect(ask).toBeDefined();
  return ask!;
}

describe('a Tic claim check for a document', () => {
  it('in a private conversation, goes only to the model on this Mac: no remote model is called', async () => {
    const cloud = vi.fn(() => ({ id: 'freerouter' as const, model: 'm', apiKey: 'k' }));
    const checks = ticModel({ local: async () => null, cloud });
    const seen: boolean[] = [];
    const ask = await askFromATurn(true, (messages, specs, facts, signal) => {
      seen.push(facts.private);
      return checks(messages, specs, facts, signal);
    });
    await expect(drain(ask([{ role: 'user', content: 'check the letter' }], [REPORT]))).rejects.toBeInstanceOf(NoLocalModel);
    expect(seen).toEqual([true]);
    expect(cloud).not.toHaveBeenCalled();
  });

  it('in an ordinary conversation, asks the turn\'s model, and wraps its one answer as a stream', async () => {
    const seen: boolean[] = [];
    const ask = await askFromATurn(false, async (_messages, _specs, facts) => {
      seen.push(facts.private);
      return turn('', [call('r', REPORT.name, { verdicts: [{ line: 1, verdict: 'new', words: 'proven track record' }] })]);
    });
    const events = await drain(ask([{ role: 'user', content: 'check the letter' }], [REPORT]));
    expect(seen).toEqual([false]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'final', turn: { toolCalls: [{ name: REPORT.name }] } });
  });

  it('askFrom passes the private flag it was given, on every call', async () => {
    const flags: boolean[] = [];
    const model: TicDeps['model'] = async (_messages, _specs, facts) => {
      flags.push(facts.private);
      return turn('');
    };
    await drain(askFrom(model, true)([], [REPORT]));
    await drain(askFrom(model, false)([], [REPORT]));
    expect(flags).toEqual([true, false]);
  });

  it('a Tic document names its claim in the reply, and the final line holds it once the person has been told', async () => {
    const folder = await tempDir();
    const tic = await firstTic();
    const t = clock();
    const BRIEF = 'A letter to the grants panel for our community garden. We have run it for three years.';
    const letter = { recipe: 'letter', from: 'Jo Smith', to: 'Grants Panel', greeting: 'Dear Panel', subject: 'Community garden grant application', paragraphs: ['We have run it for three years.', 'We have a proven track record of running community gardens over the past three years.'], closing: 'Yours sincerely', signature: 'Jo Smith' };
    const turns = scripted([turn('', [call('a', 'make_document', { action: 'create', name: 'Letter', document: letter })]), turn('The letter is ready.')]);
    const checked: string[] = [];
    const model: TicDeps['model'] = (messages, specs, facts, signal) => {
      if (!specs.some((spec) => spec.name === REPORT.name)) return turns.model(messages, specs, facts, signal);
      const hit = (messages[1]?.content ?? '').split('\n').map((l) => /^(\d+)\. (.*)$/.exec(l)).find((m) => m && m[2]!.includes('proven track record'));
      checked.push(hit ? 'named' : 'none');
      return Promise.resolve(turn('', hit ? [call('r', REPORT.name, { verdicts: Array.from({ length: 80 }, (_, i) => (i + 1 === Number(hit[1]) ? { line: i + 1, verdict: 'new', words: 'proven track record' } : { line: i + 1, verdict: 'general' })) })] : []));
    };
    const entry = await runTic(tic.id, { text: BRIEF, via: 'phone' }, { tools: [makeDocumentTicTool(folder)], model, now: t.now }, new AbortController().signal);
    expect(checked).toEqual(['named']);
    expect(entry?.text).toBe('The letter is ready.\n\nCheck these before you send it, they were not in what you gave me: proven track record.');
  });
});
