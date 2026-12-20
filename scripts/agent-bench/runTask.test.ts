// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runTask } from './runTask';
import type { BenchTask } from './tasks';

const servers: http.Server[] = [];
const folders: string[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const CREDS = { providerId: 'freerouter', model: 'm', apiKey: 'k', endpoint: undefined } as unknown as Parameters<typeof runTask>[3];

/** A server that records each request body and answers with the events the test gives for that request. */
async function fakeServer(answers: Array<Array<Record<string, unknown>>>): Promise<{ url: string; bodies: Array<Record<string, unknown>>; cancelled: string[] }> {
  const bodies: Array<Record<string, unknown>> = [];
  const cancelled: string[] = [];
  const server = http.createServer((req, res) => {
    if (req.url?.endsWith('/cancel')) {
      cancelled.push(req.url);
      res.end('{}');
      return;
    }
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      bodies.push(JSON.parse(raw));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const event of answers[bodies.length - 1] ?? []) res.write(`data: ${JSON.stringify(event)}\n\n`);
      res.end();
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, bodies, cancelled };
}

const done = (text: string) => [
  { type: 'text_delta', delta: text },
  { type: 'structured_event', event: { type: 'run.completed', runId: 'r', payload: {} } },
  { type: 'agent_done', summary: text, filesChanged: [] },
];
const card = [{ type: 'structured_event', event: { type: 'tool.approval.required', runId: 'r', payload: { toolCallId: 'c1', tool: 'run_command', reason: 'gated' } } }];

function task(extra: Partial<BenchTask> = {}): BenchTask {
  return { id: 'rt', summary: 's', mode: 'code', prompt: 'first', files: { 'a.txt': 'a\n' }, grade: () => ({ ok: true, detail: 'ok' }), ...extra };
}
function root(): string {
  const base = mkdtempSync(path.join(os.tmpdir(), 'runtask-'));
  folders.push(base);
  return path.join(base, 'repo');
}

describe('runTask options', () => {
  it('sends the autonomy level it is given, and the bench default otherwise', async () => {
    const server = await fakeServer([done('one'), done('two')]);
    await runTask(task(), 1, server.url, CREDS, { root: root(), autonomy: 'suggest_only' });
    await runTask(task(), 1, server.url, CREDS, { root: root() });
    expect(server.bodies[0]!.autonomy).toBe('suggest_only');
    expect(server.bodies[1]!.autonomy).toBe(process.env.BENCH_AUTONOMY || 'full_access_local');
  });

  it('fails a run that asks for an approval, unless the caller answers approvals itself', async () => {
    const failing = await fakeServer([[...card]]);
    await expect(runTask(task(), 1, failing.url, CREDS, { root: root() })).rejects.toThrow(/approval nobody can give/);
    expect(failing.cancelled.length).toBe(1);
    const answering = await fakeServer([[...card, ...done('finished')]]);
    const result = await runTask(task(), 1, answering.url, CREDS, { root: root(), answersApprovals: true });
    expect(result.grade.ok).toBe(true);
    expect(answering.cancelled.length).toBe(0);
  });

  it('keeps the session and the history across follow-ups, and drops both for a new session', async () => {
    const server = await fakeServer([done('first answer'), done('second answer'), done('third answer')]);
    await runTask(
      task({
        followUps: [
          { mode: 'code', prompt: 'second' },
          { mode: 'code', prompt: 'third', newSession: true },
        ],
      }),
      1,
      server.url,
      CREDS,
      { root: root() },
    );
    const [first, second, third] = server.bodies as Array<{ sessionId: string; messages: Array<{ role: string; content: string }> }>;
    expect(second!.sessionId).toBe(first!.sessionId);
    expect(second!.messages.map((message) => message.content)).toEqual(['first', 'first answer', 'second']);
    expect(third!.sessionId).not.toBe(first!.sessionId);
    expect(third!.messages.map((message) => message.content)).toEqual(['third']);
  });

describe('a probe that answers the diff gate itself (live probe P33)', () => {
  // P33 rejects the first proposal through the gate route. The harness then confirmed the same gate, got "Validation could not run",
  // recorded an agent_error, and a failed turn ends the session, so the revised proposal was never asked for.
  const gate = [
    { type: 'diff_confirmation_required', runId: 'r', awaitingConfirmation: true, filesChanged: ['a.txt'], files: [] },
    { type: 'agent_done', summary: 'proposed', filesChanged: ['a.txt'] },
  ];

  it('confirms a parked diff on its own by default', async () => {
    const server = await fakeServer([gate, done('confirmed')]);
    await runTask(task(), 1, server.url, CREDS, { root: root() });
    expect(server.bodies).toHaveLength(2);
    expect(server.bodies[1]).toMatchObject({ runId: 'r', decision: 'confirm' });
  });

  it('leaves the gate to the caller when it owns it, and goes on to the next turn', async () => {
    const server = await fakeServer([gate, done('revised')]);
    await runTask(task({ followUps: [{ mode: 'code', prompt: 'second' }] }), 1, server.url, CREDS, { root: root(), ownsDiffGate: true });
    expect(server.bodies).toHaveLength(2);
    expect(server.bodies.map((body) => body.decision)).toEqual([undefined, undefined]);
    expect((server.bodies[1]!.messages as Array<{ content: string }>).some((message) => message.content === 'second')).toBe(true);
  });
});
});
