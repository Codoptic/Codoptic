import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent, ToolCall } from '@/lib/agent/providers/types';
import { createDesign, readDesign } from '../../store';
import { findLayout } from '../../layouts';
import { sampleContent } from '../../layouts/__tests__/samples';
import { runAgentTurn, type TurnInput } from '../run';
import type { AgentEvent, TurnStream } from '../loop';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-turn-layout-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

/** A 1 by 1 PNG, enough for the attachment check to see a picture. */
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const isWorker = (messages: ChatMessage[]) => (messages[0]?.content ?? '').startsWith('You fill one board');

/** A scripted model. Main-loop steps come from `main`; board workers always fill their board from the brief. */
function scripted(main: (step: number, messages: ChatMessage[]) => { text?: string; calls?: ToolCall[]; fail?: string }) {
  const mainMessages: ChatMessage[][] = [];
  let step = 0;
  const stream: TurnStream = async function* (messages) {
    if (isWorker(messages)) {
      const system = messages[0]?.content ?? '';
      const name = /Board: "([^"]+)"/.exec(system)?.[1] ?? 'Board';
      const layout = /Layout: ([a-z-]+)/.exec(system)?.[1] ?? 'poster-notice';
      const content = sampleContent(findLayout(layout)!, 'typical', false, false);
      const turn: AssistantTurn = { text: '', toolCalls: [{ id: `w-${name}`, name: 'fill_board', input: { name, layout, content } }], stopReason: 'tool_use' };
      yield { type: 'final', turn } as ChatWithToolsStreamEvent;
      return;
    }
    mainMessages.push(messages.map((m) => ({ ...m })));
    const out = main(step++, messages);
    if (out.fail) throw new Error(out.fail);
    if (out.text) yield { type: 'text_delta', delta: out.text } as ChatWithToolsStreamEvent;
    const turn: AssistantTurn = { text: out.text ?? '', toolCalls: out.calls ?? [], stopReason: out.calls?.length ? 'tool_use' : 'end_turn' };
    yield { type: 'final', turn } as ChatWithToolsStreamEvent;
  };
  return { stream, mainMessages };
}

const planCall: ToolCall = {
  id: 'plan-1',
  name: 'plan_design',
  input: {
    kind: 'poster',
    title: 'Brightwell Labs',
    boards: [{ name: 'Cover', purpose: 'Brightwell Labs raises $2.4m', layout: 'poster-notice' }],
  },
};

const run = (designId: string, input: Partial<TurnInput>, stream: TurnStream, events: AgentEvent[] = []) =>
  runAgentTurn(designId, { message: 'A poster for Brightwell Labs', ...input }, (e) => events.push(e), undefined, stream);

describe('a turn that starts from nothing', () => {
  it('retries a refused picture without it, then a text-only answer with a shorter prompt, then builds the plan', async () => {
    const made = await createDesign({ title: 'Turn one' });
    const { stream, mainMessages } = scripted((step) => {
      if (step === 0) return { fail: '400 Bad Request: Received multimodal data but multimodal processing is not enabled.' };
      if (step === 1) return { text: 'Which colours would you like?' };
      return step === 2 ? { calls: [planCall], text: 'Made the poster.' } : { text: 'Made the poster.' };
    });
    const outcome = await run(made.id, { attachments: [{ name: 'photo.png', data: PNG_1PX }] }, stream);
    expect(outcome.saved?.ok).toBe(true);
    expect(outcome.refusals?.join(' ')).toMatch(/could not see the attached picture/);
    // Five calls, not four: the brief's name, Brightwell Labs, is on no board, so the one repair pass asks for it (brief-facts).
    expect(mainMessages).toHaveLength(5);
    const after = await readDesign(made.id);
    expect(after?.boards.map((b) => b.name)).toEqual(['Cover']);
    expect(after?.boards[0]?.fill?.layout).toBe('poster-notice');
  });

  it('says plainly that nothing was designed when the model answers in text only, twice', async () => {
    const made = await createDesign({ title: 'Turn two' });
    const { stream, mainMessages } = scripted(() => ({ text: 'What would you like the poster to say?' }));
    const outcome = await run(made.id, {}, stream);
    expect(outcome.saved).toBeUndefined();
    expect(outcome.message).toMatch(/did not design anything, so nothing was changed/);
    expect(mainMessages).toHaveLength(2);
    expect(mainMessages[1]?.at(-1)?.content).toMatch(/Design it now/);
    expect((await readDesign(made.id))?.boards).toHaveLength(0);
  });

  it('keeps a reference picture as an asset the boards can name, and tells the model its id', async () => {
    const made = await createDesign({ title: 'Turn three' });
    const { stream, mainMessages } = scripted((step) => (step === 0 ? { calls: [planCall] } : { text: 'Done.' }));
    await run(made.id, { attachments: [{ name: 'fernleaf.png', data: PNG_1PX }] }, stream);
    const assets = Object.keys((await readDesign(made.id))?.assets ?? {});
    expect(assets).toHaveLength(1);
    expect(mainMessages[0]?.at(-1)?.content).toContain(assets[0]!);
  });
});

describe('a turn on a design that already has boards', () => {
  it('does not retry a text-only answer, because a question is a valid answer', async () => {
    const made = await createDesign({ title: 'Turn four' });
    await run(made.id, { message: 'Plan' }, scripted((step) => (step === 0 ? { calls: [planCall], text: 'Made it.' } : { text: 'Made it.' })).stream);
    const { stream, mainMessages } = scripted(() => ({ text: 'Do you want it darker?' }));
    const outcome = await run(made.id, { message: 'Should it be darker?' }, stream);
    expect(mainMessages).toHaveLength(1);
    expect(outcome.message).toBeUndefined();
  });
});
