import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { AgentRuntime } from '../agentRuntime';
import { resetBackgroundJobs } from '../backgroundJobs';
import { readPlanVersions, readRevisionThread, recordPlanVersion } from '../planVersions';
import { getLiveRunThread } from '../liveRunThreads';
import type { AgentRuntimeRequest } from '../run/schemas';

// Plan versions through the real runtime, with the model scripted: a plan, a revision that keeps the research, and the refusals
// that keep approval on the version on screen.

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      yield { type: 'final', turn: await chatTurnWithTools(...args) };
    },
  };
});

const mockedTurn = vi.mocked(chatTurnWithTools);
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });

const SECTIONS = [
  'Summary',
  'Intent, Scope, and Non-Goals',
  'Repository Evidence Reviewed',
  'Implementation Milestones',
  'New Implementations',
  'File-Level Change Plan',
  'Acceptance',
  'Validation Plan',
];

/** A plan with every required section. `extra` lands under Summary so two versions differ. */
function planText(extra: string): string {
  return SECTIONS.map((section) => {
    if (section === 'Implementation Milestones') return `## ${section}\n### Milestone 1 — Add the cache\nWire the cache.\n`;
    if (section === 'Summary') return `## ${section}\nCache the lookups. ${extra}\n`;
    return `## ${section}\nSee the evidence.\n`;
  }).join('\n');
}

const planCall = (markdown: string) =>
  turn({ toolCalls: [{ id: `plan-${Math.random()}`, name: 'write_plan_artifact', input: { planMarkdown: markdown, summary: 'plan', inspectedFiles: ['src/cache.ts'], validationCommands: ['npm test'], status: 'ready' } }] });

let dir = '';
let root = '';
const savedState = process.env.CODOPTIC_STATE_DIR;
beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-plan-revision-'));
  root = path.join(dir, 'project');
  await mkdir(root);
  await writeFile(path.join(root, 'package.json'), '{}');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  mockedTurn.mockReset();
  resetBackgroundJobs();
});
afterEach(async () => {
  if (savedState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = savedState;
  resetBackgroundJobs();
  await rm(dir, { recursive: true, force: true });
});

type Event = { type: string; [key: string]: unknown };

async function run(request: Partial<AgentRuntimeRequest> & { messages: AgentRuntimeRequest['messages'] }): Promise<Event[]> {
  const events: Event[] = [];
  await new AgentRuntime().run(
    {
      sessionId: 's-plans',
      projectRoot: root,
      projectName: 'p',
      model: 'test',
      providerId: 'openai',
      apiKey: 'sk-test-not-real',
      openTabs: [],
      toolBudget: 10,
      autonomy: 'auto_safe_tools',
      attachments: [],
      mode: 'plan',
      ...request,
    } as AgentRuntimeRequest,
    (event) => {
      events.push(event as Event);
    },
    new AbortController().signal,
  );
  return events;
}

const errors = (events: Event[]) => events.filter((event) => event.type === 'agent_error').map((event) => String(event.message));

describe('plan versions through the runtime', () => {
  it('revises a plan from the thread that wrote it, records the version and what changed, and keeps the earlier one', async () => {
    mockedTurn.mockResolvedValueOnce(planCall(planText('First take.')));
    const first = await run({ messages: [{ role: 'user', content: 'Plan a cache for lookups.' }] });
    expect(errors(first)).toEqual([]);
    const [v1] = await readPlanVersions(root, 's-plans');
    expect(v1?.filePath).toMatch(/^\.agent\/plans\/.*\.md$/);
    expect(v1?.task).toBe('Plan a cache for lookups.');
    expect(await readRevisionThread(root, 's-plans', v1!.filePath)).not.toBeNull();

    mockedTurn.mockResolvedValueOnce(planCall(planText('Second take, with a TTL.')));
    const revised = await run({
      messages: [
        { role: 'user', content: 'Plan a cache for lookups.' },
        { role: 'user', content: 'Revise the plan: add a TTL' },
      ],
      planRevision: { basePlanPath: v1!.filePath, comments: 'Add a TTL to the cache.', stepTitle: 'Milestone 1 — Add the cache' },
    });
    expect(errors(revised)).toEqual([]);
    // The revision's model call carries the comments and the plan it revises; the research thread came back with it.
    const sent = JSON.stringify(mockedTurn.mock.calls.at(-1)?.[1]);
    expect(sent).toContain('Add a TTL to the cache.');
    expect(sent).toContain('Milestone 1 — Add the cache');
    expect(sent).toContain('First take.');
    const versions = await readPlanVersions(root, 's-plans');
    expect(versions).toHaveLength(2);
    const v2 = versions[1]!;
    expect(v2.parentFilePath).toBe(v1!.filePath);
    expect(v2.comments).toBe('Add a TTL to the cache.');
    expect(v2.stepTitle).toBe('Milestone 1 — Add the cache');
    expect(v2.task).toBe('Plan a cache for lookups.');
    expect(v2.changes?.sectionsChanged).toEqual(['Summary']);
    expect(v2.changes?.added).toBeGreaterThan(0);
    // The earlier version is still on disk and still readable.
    expect(await readFile(path.join(root, v1!.filePath), 'utf8')).toContain('First take.');
    const answer = String(revised.find((event) => event.type === 'agent_done')?.summary ?? '');
    expect(answer).toContain('What changed: +');
    expect(answer).toContain('Summary');
  }, 30_000);

  it('refuses to revise an older version once a newer one exists, and names the latest', async () => {
    await recordPlanVersion(root, 's-plans', { filePath: '.agent/plans/a.md', createdAt: 1, task: 'T' });
    await recordPlanVersion(root, 's-plans', { filePath: '.agent/plans/b.md', createdAt: 2, task: 'T', parentFilePath: '.agent/plans/a.md' });
    const events = await run({
      messages: [{ role: 'user', content: 'Revise the plan: change it' }],
      planRevision: { basePlanPath: '.agent/plans/a.md', comments: 'change it' },
    });
    expect(errors(events)).toEqual([expect.stringContaining('newer revision (.agent/plans/b.md)')]);
    expect(mockedTurn).not.toHaveBeenCalled();
  });

  it('refuses to build an older version, so approval covers only the version on screen', async () => {
    await recordPlanVersion(root, 's-plans', { filePath: '.agent/plans/a.md', createdAt: 1, task: 'T' });
    await recordPlanVersion(root, 's-plans', { filePath: '.agent/plans/b.md', createdAt: 2, task: 'T', parentFilePath: '.agent/plans/a.md' });
    const events = await run({ mode: 'code', messages: [{ role: 'user', content: 'Build from the approved plan at .agent/plans/a.md.' }] });
    expect(errors(events)).toEqual([expect.stringContaining('newer revision (.agent/plans/b.md)')]);
    expect(events.some((event) => event.type === 'run.created')).toBe(false);
    expect(mockedTurn).not.toHaveBeenCalled();
  });

  it('refuses a revision outside the plan folder, and a revision sent outside Plan mode', async () => {
    const outside = await run({
      messages: [{ role: 'user', content: 'Revise the plan: x' }],
      planRevision: { basePlanPath: '../package.json', comments: 'x' },
    });
    expect(errors(outside)).toEqual(['That plan file is not part of this project’s plans.']);
    const wrongMode = await run({
      mode: 'code',
      messages: [{ role: 'user', content: 'Revise the plan: x' }],
      planRevision: { basePlanPath: '.agent/plans/a.md', comments: 'x' },
    });
    expect(errors(wrongMode)).toEqual(['Plan comments can only revise a plan in Plan mode.']);
    expect(mockedTurn).not.toHaveBeenCalled();
  });

  it('registers a live run while it works and removes it when the run ends', async () => {
    const events: Event[] = [];
    let sawLiveDuringModelCall = false;
    // The run's id is in its events; while the model is answering, the run must be in the live registry.
    const runIdsSoFar = () => Array.from(new Set(JSON.stringify(events).match(/run:[A-Za-z0-9:_.-]+/g) ?? []));
    mockedTurn.mockImplementationOnce(async () => {
      sawLiveDuringModelCall = runIdsSoFar().some((id) => getLiveRunThread(id)?.sessionId === 's-live-reg');
      return planCall(planText('Live.'));
    });
    await new AgentRuntime().run(
      {
        sessionId: 's-live-reg', projectRoot: root, projectName: 'p', model: 'test', providerId: 'openai', apiKey: 'sk-test-not-real',
        openTabs: [], toolBudget: 10, autonomy: 'auto_safe_tools', attachments: [], mode: 'plan',
        messages: [{ role: 'user', content: 'Plan the live check.' }],
      } as AgentRuntimeRequest,
      (event) => {
        events.push(event as Event);
      },
      new AbortController().signal,
    );
    expect(sawLiveDuringModelCall).toBe(true);
    const ids = runIdsSoFar();
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(getLiveRunThread(id)).toBeUndefined();
  }, 30_000);
});
