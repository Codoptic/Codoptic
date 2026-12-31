import { describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatWithToolsStreamEvent, ProviderSession } from '@/lib/agent/providers';
import { tempDir } from '@/lib/documents/__tests__/fixtures';
import type { CodeAgentContext } from '../tools/context';

// The run's own model is the one the claim check asks: the provider stream is replaced, so no real model is called.
const streamSpy = vi.hoisted(() => vi.fn());
vi.mock('@/lib/agent/providers', async (original) => ({ ...(await original<typeof import('@/lib/agent/providers')>()), chatTurnWithToolsStream: streamSpy }));

const { runMakeDocumentCode } = await import('../tools/documentTools');

const BRIEF = 'A letter to the grants panel for our community garden. We have run it for three years.';
const letter = {
  recipe: 'letter',
  from: 'Jo Smith',
  to: 'Grants Panel',
  greeting: 'Dear Panel',
  subject: 'Community garden grant application',
  paragraphs: ['We have run it for three years.', 'We have a proven track record of running community gardens over the past three years.'],
  closing: 'Yours sincerely',
  signature: 'Jo Smith',
};
const session = { id: 'run-session', model: 'run-model', endpoint: 'https://example.invalid' } as unknown as ProviderSession;

/** A stream reply that names the one phrase it finds in the numbered lines it was sent. */
function namesProofOfRecord() {
  streamSpy.mockImplementation(async function* (_session: unknown, messages: Array<{ content: string }>) {
    const lines = (messages[1]?.content ?? '').split('\n').map((l) => /^(\d+)\. (.*)$/.exec(l)).filter((m): m is RegExpExecArray => m !== null);
    const hit = lines.find((m) => m[2]!.includes('proven track record'));
    const calls = hit ? [{ id: 'c', name: 'report_claims', input: { verdicts: Array.from({ length: 80 }, (_, i) => (i + 1 === Number(hit[1]) ? { line: i + 1, verdict: 'new', words: 'proven track record' } : { line: i + 1, verdict: 'general' })) } }] : [];
    yield { type: 'final', turn: { text: '', toolCalls: calls, stopReason: 'tool_use' } as AssistantTurn } as ChatWithToolsStreamEvent;
  });
}

const ctxFor = (root: string, extra: Partial<CodeAgentContext> = {}) => ({ root, ledger: new Map(), emitRuntime: async () => undefined, given: () => ({ all: BRIEF, person: BRIEF }), ...extra }) as unknown as CodeAgentContext;

describe('Code Space make_document: the claim check uses the run\'s own model', () => {
  it('asks the run\'s session with the run\'s stop signal, and names the claim on the first try', async () => {
    streamSpy.mockReset();
    namesProofOfRecord();
    const stop = new AbortController();
    const ctx = ctxFor(await tempDir(), { modelSession: session, signal: stop.signal });
    const result = await runMakeDocumentCode({ id: 'a', name: 'make_document', input: { action: 'create', name: 'Letter', document: letter } }, ctx);
    expect(result.isError).toBeFalsy();
    expect(streamSpy).toHaveBeenCalledTimes(1);
    expect(streamSpy.mock.calls[0]?.[0]).toBe(session);
    expect(streamSpy.mock.calls[0]?.[3]).toEqual(expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(result.content).toContain('These were not in the request or in anything you read: "proven track record"');
    expect(ctx.unsourced?.get('Letter.docx')).toEqual(['proven track record']);
  });

  it('with no model session, no check runs and the file is made as before', async () => {
    streamSpy.mockReset();
    const ctx = ctxFor(await tempDir());
    const result = await runMakeDocumentCode({ id: 'b', name: 'make_document', input: { action: 'create', name: 'Letter', document: letter } }, ctx);
    expect(result.isError).toBeFalsy();
    expect(streamSpy).not.toHaveBeenCalled();
    expect(result.content).not.toContain('not in the request');
    expect(ctx.unsourced?.get('Letter.docx')).toEqual([]);
  });
});
