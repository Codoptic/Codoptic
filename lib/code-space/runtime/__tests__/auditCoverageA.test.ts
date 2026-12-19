// @vitest-environment node
import { chmod, mkdir, mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { POST as postAgent } from '@/app/api/code-space/agent/route';
import { checkOutboundModelUrl } from '@/lib/security/outboundUrl';
import { AgentRuntime } from '../agentRuntime';
import { CoworkingRunManager } from '../coworkingRunManager';
import { JsonCodeSpaceStore } from '../serverStore';
import { JsonlEventStore } from '../eventStore';
import { CodeAgentLoop } from '../codeAgentLoop';
import { finishCode } from '../run/codeMode';
import type { RuntimeHost } from '../run/host';
import type { AgentRuntimeRequest } from '../run/schemas';
import { saveSessionThread, loadSessionThread } from '../sessionThreadStore';
import { isMutatingTool, ToolBudget } from '../toolBudget';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { stopRunJobs } from '../tools/terminalTools';
import { alreadyRead } from './alreadyRead';

// Only the model provider is replaced: every audited function below runs for real.
vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      const turn = await chatTurnWithTools(...args);
      if (turn.text) yield { type: 'text_delta', delta: turn.text };
      yield { type: 'final', turn };
    },
  };
});

const mockedTurn = vi.mocked(chatTurnWithTools);

// The app's shared stores are process-wide singletons that fix their file path on first use, so they go to the
// gitignored cache folder the app uses by default. Removed in afterAll.
const SHARED_STORE_DIR = path.join(process.cwd(), '.codoptic-cache', 'audit-coverage-a');
process.env.CODE_SPACE_SERVER_STORE_PATH ??= path.join(SHARED_STORE_DIR, 'server-store.json');
afterAll(async () => {
  await rm(SHARED_STORE_DIR, { recursive: true, force: true });
  await rmdir(path.dirname(SHARED_STORE_DIR)).catch(() => undefined);
});

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}

// Scratch folders live under the working directory with a `.tmp-` name and are removed in afterEach.
const scratch: string[] = [];
async function makeScratch(name: string): Promise<string> {
  const dir = await mkdtemp(path.join(process.cwd(), `.tmp-audit-a-${name}-`));
  scratch.push(dir);
  return dir;
}

let savedEnv: Record<string, string | undefined> = {};
beforeEach(() => {
  mockedTurn.mockReset();
  savedEnv = {
    CODOPTIC_STATE_DIR: process.env.CODOPTIC_STATE_DIR,
    CODE_SPACE_SESSION_THREAD_DIR: process.env.CODE_SPACE_SESSION_THREAD_DIR,
    CODE_SPACE_EVENT_STORE_DIR: process.env.CODE_SPACE_EVENT_STORE_DIR,
    CODE_SPACE_SERVER_STORE_PATH: process.env.CODE_SPACE_SERVER_STORE_PATH,
  };
});

afterEach(async () => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const dir of scratch.splice(0)) {
    await chmod(dir, 0o700).catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

function makeContext(root: string, runId: string, events: AgentSSEEvent[], autonomy: CodeAgentContext['autonomy'] = 'full_access_local'): CodeAgentContext {
  return {
    root,
    runId,
    projectId: 'proj-a',
    sessionId: 'sess-a',
    autonomy,
    emit: (event) => {
      events.push(event);
    },
    emitRuntime: async () => {},
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: alreadyRead(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
  };
}

describe('audit group A: API and search output', () => {
  it('API-5: a model endpoint on a link-local or cloud-metadata address is refused before any run starts', async () => {
    // Before the fix the route accepted any endpoint and started a run that sent the API key there.
    const root = await makeScratch('api5');
    const req = new NextRequest('http://localhost/api/code-space/agent', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: 's-api5',
        projectRoot: root,
        projectName: 'demo',
        messages: [{ role: 'user', content: 'hello' }],
        providerId: 'openai',
        apiKey: 'test-key-audit',
        endpoint: 'http://169.254.169.254/latest/meta-data',
        mode: 'ask',
      }),
    });
    const res = await postAgent(req);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Model endpoint refused: Link-local and cloud metadata/);
  });

  it('API-5: the outbound check still allows loopback and LAN model hosts, and refuses an IPv4-mapped metadata address', () => {
    // Pins the "loopback and LAN stay allowed" half of the decision, so the fix cannot close local models too.
    expect(checkOutboundModelUrl('http://localhost:11434/v1').ok).toBe(true);
    expect(checkOutboundModelUrl('http://127.0.0.1:1234/v1').ok).toBe(true);
    expect(checkOutboundModelUrl('http://192.168.1.20:8000/v1').ok).toBe(true);
    expect(checkOutboundModelUrl('http://[::ffff:169.254.169.254]/').ok).toBe(false);
    expect(checkOutboundModelUrl('http://[fe80::1]/v1').ok).toBe(false);
  });

  it('SR-3: a glob page is cut at whole paths within the cap, and every path is reachable by paging', async () => {
    // Bug: the page was clipped at 24k characters, so the "more; call glob again" note and the tail paths were lost.
    const root = await makeScratch('sr3');
    const dir = path.join(root, 'big');
    await mkdir(dir);
    const names: string[] = [];
    for (let i = 0; i < 210; i += 1) {
      const name = `f${String(i).padStart(3, '0')}-${'segment'.repeat(18)}.ts`;
      names.push(`big/${name}`);
      await writeFile(path.join(dir, name), '', 'utf8');
    }
    const executor = new ToolExecutor();
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(root, 'run-sr3', events);

    const first = await executor.execute({ id: 'g1', name: 'glob', input: { pattern: 'big/*.ts' } }, ctx);
    expect(first.content.length).toBeLessThanOrEqual(24_000);
    expect(first.content).not.toContain('[truncated');
    const note = first.content.match(/…\[(\d+) more; call glob again with offset=(\d+)\]$/);
    expect(note).not.toBeNull();
    const shown = first.content.split('\n').filter((line) => line.startsWith('big/'));
    expect(shown.length).toBe(Number(note?.[2]));

    const second = await executor.execute({ id: 'g2', name: 'glob', input: { pattern: 'big/*.ts', offset: Number(note?.[2]) } }, ctx);
    const rest = second.content.split('\n').filter((line) => line.startsWith('big/'));
    expect([...shown, ...rest].sort()).toEqual(names.sort());
  });

  it('SR-6: search output cut at the 16 MB ripgrep cap is flagged as incomplete', async () => {
    // Bug: ripgrep was killed at 16 MB and the result read as a complete answer with no note.
    const root = await makeScratch('sr6');
    const line = `needle ${'x'.repeat(4000)}`;
    const body = Array.from({ length: 100 }, () => line).join('\n');
    for (let i = 0; i < 60; i += 1) await writeFile(path.join(root, `big-${i}.txt`), body, 'utf8');
    const executor = new ToolExecutor();
    const ctx = makeContext(root, 'run-sr6', []);

    const result = await executor.execute({ id: 's1', name: 'search_text', input: { query: 'needle', mode: 'content' } }, ctx);
    expect(result.content).toContain('search output exceeded 16 MB and was cut short; the matches shown are incomplete');
  });
});

describe('audit group A: budgets and jobs', () => {
  it('TL-1: a subagent mutation is charged to the parent run budget through the loop context', async () => {
    // Bug: the loop never wired ctx.chargeMutations, so a helper's edits did not count against the parent budget.
    const root = await makeScratch('tl1');
    mockedTurn.mockResolvedValueOnce(turn({ text: 'Nothing to change.', stopReason: 'end_turn' }));
    const budget = new ToolBudget(3, 20);
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(root, 'run-tl1', events);
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Check the project.');

    await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget });

    expect(ctx.mutationBudgetExhausted?.()).toBe(false);
    ctx.chargeMutations?.(3);
    expect(budget.mutationsUsed).toBe(3);
    expect(ctx.mutationBudgetExhausted?.()).toBe(true);
  });

  it('TL-5: job_kill refuses a background job another run started, and the owning run can still stop it', async () => {
    // Bug: job_kill stopped any run's job, because jobControllers is module-global and had no owner check.
    const root = await makeScratch('tl5');
    const executor = new ToolExecutor();
    const ownerCtx = makeContext(root, 'run-tl5-owner', []);
    const started = await executor.execute({ id: 'b1', name: 'run_command', input: { command: 'sleep 5', background: true } }, ownerCtx);
    // Job ids contain colons ("job:<time>:<random>"), so the id runs up to the ": " before the command.
    const jobId = started.content.match(/Started background job (\S+): /)?.[1];
    expect(jobId).toBeTruthy();

    const otherCtx = makeContext(root, 'run-tl5-other', []);
    const refused = await executor.execute({ id: 'k1', name: 'job_kill', input: { jobId } }, otherCtx);
    expect(refused.isError).toBe(true);
    expect(refused.content).toMatch(/belongs to another run, so it was not stopped/);

    const stopped = await executor.execute({ id: 'k2', name: 'job_kill', input: { jobId } }, ownerCtx);
    expect(stopped.content).toMatch(/Stopping job/);
    expect(stopRunJobs('run-tl5-owner')).toBe(0);
  });

  it('TL-6: propose_memory_update is a mutating tool, so a call is charged to the mutation budget', async () => {
    // Bug: the tool is listed read-only, so it cost nothing; a successful call writes /memories.
    expect(isMutatingTool('propose_memory_update')).toBe(true);
    expect(isMutatingTool('read_file')).toBe(false);
    const root = await makeScratch('tl6');
    mockedTurn.mockResolvedValueOnce(
      turn({
        toolCalls: [{ id: 'm1', name: 'propose_memory_update', input: { path: '/memories/audit.md', content: 'Use pnpm.', reason: 'audit test' } }],
      }),
    );
    mockedTurn.mockResolvedValueOnce(turn({ text: 'Saved.', stopReason: 'end_turn' }));
    const budget = new ToolBudget(5, 20);
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Remember that the project uses pnpm.');

    await loop.run(makeContext(root, 'run-tl6', []), { session: { id: 'openai', model: 'test', apiKey: '' }, budget });

    expect(budget.mutationsUsed).toBe(1);
  });
});

describe('audit group A: run persistence', () => {
  // A host whose coworking.create throws: the run then fails before its loop exists, which is the CL-2 / CL-3 path.
  const failingHost = { coworking: { create: async () => Promise.reject(new Error('coworking store unavailable')) } } as unknown as RuntimeHost;

  function failedRunArgs(sessionId: string, root: string, emitted: Array<{ type: string; payload: unknown }>, messages: Array<{ role: 'user' | 'assistant'; content: string }>) {
    const request: AgentRuntimeRequest = {
      sessionId,
      projectRoot: root,
      projectName: 'demo',
      messages,
      providerId: 'local',
      apiKey: '',
      openTabs: [],
      mode: 'code',
      toolBudget: 10,
      autonomy: 'auto_safe_tools',
      attachments: [],
      model: '',
    };
    return [
      failingHost,
      request,
      root,
      'second prompt',
      {} as never,
      [] as never,
      (() => undefined) as never,
      async (type: string, payload: unknown) => {
        emitted.push({ type, payload });
      },
      'run-cl2',
      [] as never,
      [] as never,
      {} as never,
      {} as never,
      undefined,
    ] as const;
  }

  it('CL-2: a run that fails before its loop keeps the user new message in the saved thread', async () => {
    // Bug: the saved thread lacked the latest user message, so the next turn silently dropped it.
    const root = await makeScratch('cl2');
    const threadDir = await makeScratch('cl2-threads');
    process.env.CODE_SPACE_SESSION_THREAD_DIR = threadDir;
    await saveSessionThread({
      sessionId: 'sess-cl2',
      root,
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'first prompt' },
        { role: 'assistant', content: 'first answer' },
      ],
      savedAt: Date.now(),
      turns: 1,
    });
    const emitted: Array<{ type: string; payload: unknown }> = [];
    const args = failedRunArgs('sess-cl2', root, emitted, [
      { role: 'user', content: 'first prompt' },
      { role: 'assistant', content: 'first answer' },
      { role: 'user', content: 'second prompt' },
    ]);

    await finishCode(...args).catch(() => undefined);

    const saved = await loadSessionThread('sess-cl2', root);
    expect(saved?.messages.at(-1)).toMatchObject({ role: 'user', content: 'second prompt' });
  });

  it.skipIf(process.getuid?.() === 0)('CL-3: a failed session thread save is reported as run.persistence.failed, not dropped', async () => {
    // Bug: the save's .catch swallowed the error, so the user was never told the conversation was not kept.
    const root = await makeScratch('cl3');
    const threadDir = await makeScratch('cl3-threads');
    process.env.CODE_SPACE_SESSION_THREAD_DIR = threadDir;
    await saveSessionThread({
      sessionId: 'sess-cl3',
      root,
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'first prompt' },
      ],
      savedAt: Date.now(),
      turns: 1,
    });
    // Load still works, but the write cannot land.
    await chmod(threadDir, 0o500);
    const emitted: Array<{ type: string; payload: unknown }> = [];
    const args = failedRunArgs('sess-cl3', root, emitted, [
      { role: 'user', content: 'first prompt' },
      { role: 'user', content: 'second prompt' },
    ]);

    await finishCode(...args).catch(() => undefined);

    const persistence = emitted.find((event) => event.type === 'run.persistence.failed');
    expect(persistence?.payload).toMatchObject({ what: 'session thread' });
  });
});

describe('audit group A: run end', () => {
  // A code-mode run whose model asks for one new file and then finishes. Only the provider is replaced.
  function codeTurns() {
    mockedTurn.mockResolvedValueOnce(
      turn({
        toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'notes-a.txt', content: 'hello\n', reason: 'audit test' }] } }],
      }),
    );
    mockedTurn.mockResolvedValue(turn({ text: 'Created notes-a.txt.', stopReason: 'end_turn' }));
  }

  function runRequest(root: string, sessionId: string) {
    return {
      sessionId,
      projectRoot: root,
      projectName: 'demo',
      messages: [{ role: 'user' as const, content: 'Create notes-a.txt with hello.' }],
      mode: 'code' as const,
      model: 'test',
      providerId: 'openai' as const,
      apiKey: 'test-key-audit',
      openTabs: [],
      toolBudget: 20,
      autonomy: 'full_access_local' as const,
      attachments: [],
    };
  }

  function phaseOf(event: AgentSSEEvent): string | undefined {
    if (event.type !== 'structured_event') return undefined;
    if (event.event.type !== 'coworking.phase.changed') return undefined;
    const payload = event.event.payload as { phase?: string } | undefined;
    return payload?.phase;
  }

  function runIdOf(events: AgentSSEEvent[]): string | undefined {
    for (const event of events) {
      if (event.type === 'structured_event' && event.event.runId) return event.event.runId;
    }
    return undefined;
  }

  it('CL-1: a Stop during validation ends the run as cancelled, without the supervisor or run.completed', async () => {
    // Bug: validation ignored the Stop, the supervisor ran, and run.completed followed run.cancelled.
    const root = await makeScratch('cl1');
    const stateDir = await makeScratch('cl1-state');
    process.env.CODOPTIC_STATE_DIR = path.join(stateDir, 'projects');
    process.env.CODE_SPACE_EVENT_STORE_DIR = path.join(stateDir, 'events');
    process.env.CODE_SPACE_SESSION_THREAD_DIR = path.join(stateDir, 'threads');
    codeTurns();
    const controller = new AbortController();
    const events: AgentSSEEvent[] = [];
    // Own event store and coworking store per test: the shared singletons would keep the first test's folders.
    const runtime = new AgentRuntime(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new JsonlEventStore(),
      undefined,
      new CoworkingRunManager(new JsonCodeSpaceStore(path.join(stateDir, 'server.json'))),
    );

    await runtime.run(runRequest(root, 'sess-cl1'), (event) => {
      events.push(event);
      if (phaseOf(event) === 'validating') controller.abort();
    }, controller.signal);

    const types = events.flatMap((event) => (event.type === 'structured_event' ? [event.event.type] : []));
    expect(types).toContain('run.cancelled');
    expect(types).not.toContain('run.completed');
    expect(events.some((event) => event.type === 'supervisor_verdict')).toBe(false);
  });

  it('CL-5: a Stop during execution leaves the coworking view off executing', async () => {
    // Bug: a run that ended mid-phase kept the coworking phase on executing forever.
    const root = await makeScratch('cl5');
    const stateDir = await makeScratch('cl5-state');
    process.env.CODOPTIC_STATE_DIR = path.join(stateDir, 'projects');
    process.env.CODE_SPACE_EVENT_STORE_DIR = path.join(stateDir, 'events');
    process.env.CODE_SPACE_SESSION_THREAD_DIR = path.join(stateDir, 'threads');
    codeTurns();
    const controller = new AbortController();
    const events: AgentSSEEvent[] = [];
    const coworking = new CoworkingRunManager(new JsonCodeSpaceStore(path.join(stateDir, 'server.json')));
    const runtime = new AgentRuntime(undefined, undefined, undefined, undefined, undefined, new JsonlEventStore(), undefined, coworking);

    await runtime.run(runRequest(root, 'sess-cl5'), (event) => {
      events.push(event);
      if (phaseOf(event) === 'executing') controller.abort();
    }, controller.signal);

    const runId = runIdOf(events);
    expect(runId).toBeTruthy();
    const run = await coworking.get(runId ?? '');
    expect(run?.phase).not.toBe('executing');
    expect(run?.phase).not.toBe('validating');
  });
});
