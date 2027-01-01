// @vitest-environment node
// Seeded random mixes against the editor server, in one process: the real AcpServer and framing, a fake backend that
// plays runs in any order, and a fake editor that answers approvals at random, cancels, sends bad lines and splits its
// input at random places. The rule: every request the editor sends gets exactly one answer, every answer is a whole
// message, and each prompt ends with one stop reason or one error. The same seed gives the same mix.
import os from 'node:os';
import { describe, expect, it } from 'vitest';
import { LineReader } from '../framing';
import { AcpServer, ERR } from '../server/server';
import { BackendError, type CodopticBackend, type Decision } from '../server/backend';

function rng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TRIALS = 300;
const STOP_REASONS = new Set(['end_turn', 'cancelled']);
const KNOWN_ERRORS = new Set<number>(Object.values(ERR));

/** A backend whose runs play a short script: a plain answer, an approval (answered later), or a long run until cancelled. */
function fakeBackend(random: () => number): CodopticBackend {
  const parked = new Map<string, (decision: Decision) => void>();
  const active = new Map<string, () => void>();
  let runs = 0;
  return {
    async probe() {
      if (random() < 0.05) throw new BackendError('down', 'No Codoptic server answered.');
    },
    async startTurn(body, signal) {
      runs += 1;
      const runId = `run:t:${runs}`;
      const prompt = String((body.messages as Array<{ content: string }>)[0]?.content ?? '');
      const script = prompt.includes('approval') ? 'approval' : prompt.includes('slow') ? 'slow' : 'hello';
      const encoder = new TextEncoder();
      return new ReadableStream<Uint8Array>({
        start(controller) {
          let closed = false;
          const send = (event: unknown) => {
            if (!closed) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          };
          const close = () => {
            if (closed) return;
            closed = true;
            active.delete(runId);
            try {
              controller.close();
            } catch {
              // Already closed by the reader.
            }
          };
          const finish = () => {
            send({ type: 'structured_event', event: { type: 'run.completed', runId, payload: { filesChanged: [] } } });
            close();
          };
          active.set(runId, () => {
            if (closed) return;
            send({ type: 'structured_event', event: { type: 'run.cancelled', runId, payload: {} } });
            close();
          });
          signal.addEventListener('abort', close, { once: true });
          send({ type: 'structured_event', event: { type: 'run.created', runId, payload: {} } });
          if (script === 'hello') {
            send({ type: 'text_delta', delta: 'Hel' });
            send({ type: 'text_delta', delta: 'lo' });
            finish();
          } else if (script === 'approval') {
            const id = `call-${runs}`;
            send({ type: 'tool_start', toolCallId: id, tool: 'write_file', input: {} });
            send({ type: 'structured_event', event: { type: 'tool.approval.required', runId, payload: { toolCallId: id, tool: 'write_file', reason: 'writes', everyTime: random() < 0.3, setup: random() < 0.15 ? 'screen' : undefined, site: random() < 0.1 ? 'example' : undefined } } });
            parked.set(id, (decision) => {
              send({ type: 'tool_result', toolCallId: id, tool: 'write_file', ...(decision.approve ? { output: 'ok' } : { error: 'declined' }) });
              finish();
            });
          } else {
            send({ type: 'text_delta', delta: 'working ' });
          }
        },
      });
    },
    async scopeOf() {
      return 'action' as const;
    },
    async decide(toolCallId, decision) {
      const answer = parked.get(toolCallId);
      if (!answer) throw new BackendError('failed', 'That approval is not waiting.');
      parked.delete(toolCallId);
      answer(decision);
    },
    async cancel(runId) {
      active.get(runId)?.();
      active.delete(runId);
    },
    async creds() {
      return { model: 'm', providerId: 'freerouter', apiKey: 'k' };
    },
  };
}

interface TrialResult {
  problems: string[];
  prompts: number;
  requests: number;
}

async function runTrial(seed: number): Promise<TrialResult> {
  const random = rng(seed);
  const problems: string[] = [];
  const answered = new Map<number, number>();
  const results = new Map<number, Record<string, unknown>>();
  const editorAsks = new Map<number, number>();
  const promptIds: number[] = [];
  const folder = os.tmpdir();
  const sessions: string[] = [];
  let nextId = 1;
  const reader = new LineReader();

  const respond = (line: string) => {
    // The editor's own answers to the server's requests: a permission (random choice) or a file read (an error or text).
    const message = JSON.parse(line) as { id?: number | string | null; method?: string; params?: { options?: Array<{ optionId: string }> }; result?: unknown; error?: unknown };
    if (message.method && message.id !== undefined && message.id !== null) {
      const id = Number(message.id);
      editorAsks.set(id, (editorAsks.get(id) ?? 0) + 1);
      const reply = (body: object) => setImmediate(() => feed(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\n'));
      if (message.method === 'session/request_permission') {
        const options = message.params?.options ?? [];
        const pick = options.length && random() < 0.8 ? options[Math.floor(random() * options.length)]!.optionId : null;
        reply({ result: { outcome: pick ? { outcome: 'selected', optionId: pick } : { outcome: 'cancelled' } } });
      } else reply({ error: { code: -32002, message: 'no such file' } });
      return;
    }
    if (message.method === 'session/update') return;
    if (message.id !== undefined && message.id !== null && (message.result !== undefined || message.error !== undefined)) {
      const id = Number(message.id);
      answered.set(id, (answered.get(id) ?? 0) + 1);
      const result = (message.result ?? {}) as Record<string, unknown>;
      results.set(id, result);
      if (typeof result.stopReason === 'string' && !STOP_REASONS.has(result.stopReason)) problems.push(`stop reason ${result.stopReason}`);
      const error = message.error as { code?: number } | undefined;
      if (error && !KNOWN_ERRORS.has(error.code ?? 0)) problems.push(`unknown error code ${error.code}`);
    }
  };

  const server = new AcpServer({
    backend: fakeBackend(random),
    write: (chunk) => {
      for (const piece of chunk.split('\n')) {
        if (!piece) continue;
        try {
          JSON.parse(piece);
        } catch {
          problems.push('a line that is not JSON reached the editor');
          continue;
        }
        respond(piece);
      }
    },
    redact: (value) => value,
    probeMs: 200,
  });

  // The editor's input is split at random places, as a pipe does.
  function feed(text: string): void {
    let at = 0;
    while (at < text.length) {
      const size = 1 + Math.floor(random() * 40);
      for (const item of reader.push(text.slice(at, at + size))) server.receive(item);
      at += size;
    }
  }

  const request = (method: string, params: object): number => {
    const id = nextId++;
    feed(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return id;
  };
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const waitFor = async (test: () => boolean, rounds = 2_000) => {
    for (let i = 0; i < rounds && !test(); i += 1) await tick();
  };

  request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: random() < 0.5, writeTextFile: false } } });
  const steps = 4 + Math.floor(random() * 10);
  for (let step = 0; step < steps; step += 1) {
    const roll = random();
    if (roll < 0.15 || sessions.length === 0) {
      const id = request('session/new', { cwd: folder, mcpServers: [] });
      await waitFor(() => answered.has(id));
      const session = results.get(id)?.sessionId;
      if (typeof session === 'string' && sessions.length < 3) sessions.push(session);
    } else if (roll < 0.2) {
      feed('not json\n');
    } else if (roll < 0.25) {
      feed('[1,2]\n');
    } else if (roll < 0.6) {
      const sessionId = sessions[Math.floor(random() * sessions.length)]!;
      const text = ['say hello', 'approval please', 'slow work'][Math.floor(random() * 3)]!;
      const id = request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
      promptIds.push(id);
      if (text.includes('slow')) {
        // A slow prompt is stopped, as a person would stop it, after it has started.
        await waitFor(() => false, 3);
        feed(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } })}\n`);
      }
    } else {
      await waitFor(() => false, 2);
    }
  }
  // Every prompt must end: a slow one is cancelled; an approval is answered by the editor's policy above.
  for (const sessionId of sessions) feed(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } })}\n`);
  await waitFor(() => promptIds.every((id) => answered.has(id)), 20_000);
  await server.close();
  for (const id of promptIds) {
    if (!answered.has(id)) problems.push(`prompt ${id} was never answered`);
  }
  for (const [id, count] of answered) if (count !== 1) problems.push(`request ${id} was answered ${count} times`);
  for (const [id, count] of editorAsks) if (count !== 1) problems.push(`the editor was asked ${id} ${count} times`);
  return { problems, prompts: promptIds.length, requests: nextId - 1 };
}

describe('editor server: seeded random mixes', () => {
  it(`keeps the rule "every request answered exactly once" over ${TRIALS} seeded mixes`, async () => {
    const failures: Array<{ seed: number; problems: string[] }> = [];
    let prompts = 0;
    let requests = 0;
    for (let seed = 1; seed <= TRIALS; seed += 1) {
      const result = await runTrial(seed);
      prompts += result.prompts;
      requests += result.requests;
      if (result.problems.length) failures.push({ seed, problems: result.problems });
    }
    expect(failures.slice(0, 5)).toEqual([]);
    expect(prompts).toBeGreaterThan(TRIALS);
    expect(requests).toBeGreaterThan(TRIALS * 3);
  }, 120_000);
});
