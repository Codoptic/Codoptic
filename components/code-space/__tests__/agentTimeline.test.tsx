import { describe, expect, it } from 'vitest';
import { buildAgentTimeline } from '../agentTimeline';
import { splitUnifiedDiffIntoHunks } from '../diffHunks';
import type { CodeSpaceAgentSession } from '@/lib/code-space/core';

function createSession(): CodeSpaceAgentSession {
  const now = 1_800_000_000_000;
  return {
    id: 'session-1',
    projectId: 'project-1',
    title: 'Timeline session',
    status: 'running',
    mode: 'code',
    messages: [
      { id: 'user-1', role: 'user', content: 'Fix proposal reset.', createdAt: now },
      { id: 'assistant-1', role: 'assistant', content: "I'll trace proposal state.", createdAt: now + 10 },
    ],
    toolCalls: [
      {
        id: 'tool-1',
        name: 'read_file',
        status: 'success',
        summary: 'Completed',
        input: { path: 'backend/reset.py' },
        output: 'ok',
        createdAt: now + 20,
        updatedAt: now + 21,
      },
      {
        id: 'tool-2',
        name: 'search_text',
        status: 'success',
        summary: 'Completed',
        input: { query: 'proposal state' },
        output: 'ok',
        createdAt: now + 22,
        updatedAt: now + 23,
      },
    ],
    plan: [],
    clarifyingQuestions: [],
    todos: [],
    changesets: [],
    verificationResults: [
      { id: 'verify-1', command: 'npm run typecheck', status: 'failed', output: 'Type error' },
    ],
    createdAt: now,
    updatedAt: now + 40,
    archived: false,
    localCacheVersion: 0,
    toolBudget: 50,
    toolCallCount: 2,
    filesChanged: [],
    agentChangesets: [],
  };
}

describe('buildAgentTimeline', () => {
  it('orders prompt, narration, tool lines, patches, review gate, and validation inline', () => {
    const session = createSession();
    const unifiedDiff = '@@ -1 +1 @@\n-old\n+new';
    const items = buildAgentTimeline({
      session,
      pendingDiffs: [
        {
          diffId: 'diff-1',
          filePath: 'backend/reset.py',
          oldContent: 'old',
          newContent: 'new',
          unifiedDiff,
          hunks: splitUnifiedDiffIntoHunks(unifiedDiff, 'old', 'new'),
          hunkStatus: {},
        },
      ],
      appliedDiffs: [],
    });

    expect(items.map((item) => item.kind)).toEqual([
      'user_prompt',
      'assistant_text',
      'tool_group',
      'patch_card',
      'review_gate',
      'validation_summary',
    ]);
    expect(items.find((item) => item.kind === 'tool_group')).toMatchObject({
      text: 'Read 1 file, searched 1 time',
      calls: [
        expect.objectContaining({ label: 'Read backend/reset.py', filePath: 'backend/reset.py' }),
        expect.objectContaining({ label: 'Search "proposal state"' }),
      ],
    });
    expect(items.find((item) => item.kind === 'patch_card')).toMatchObject({
      title: 'reset.py',
      added: 1,
      removed: 1,
      status: 'pending',
    });
  });

  it('groups tool calls between messages, counting distinct files', () => {
    const session = createSession();
    session.toolCalls.push(
      {
        id: 'tool-3',
        name: 'read_file',
        status: 'success',
        summary: 'Completed',
        input: { path: 'backend/reset.py' },
        output: 'ok',
        createdAt: session.updatedAt + 1,
        updatedAt: session.updatedAt + 1,
      },
      {
        id: 'tool-4',
        name: 'read_file',
        status: 'success',
        summary: 'Completed',
        input: { path: 'backend/jobs.py' },
        output: 'ok',
        createdAt: session.updatedAt + 2,
        updatedAt: session.updatedAt + 2,
      },
      {
        id: 'tool-5',
        name: 'search_text',
        status: 'success',
        summary: 'Completed',
        input: { query: 'clear all versions', glob: '*.py' },
        output: 'ok',
        createdAt: session.updatedAt + 3,
        updatedAt: session.updatedAt + 3,
      },
    );

    session.toolCalls.push({
      id: 'tool-6',
      name: 'run_command',
      status: 'error',
      summary: 'failed',
      input: { command: 'npm test', description: 'Run the unit tests' },
      error: 'Exit code 1',
      createdAt: session.updatedAt + 4,
      updatedAt: session.updatedAt + 4,
    });
    // A new assistant message splits the groups.
    session.messages.push({ id: 'assistant-2', role: 'assistant', content: 'Now the jobs file.', createdAt: session.updatedAt + 1 });

    const items = buildAgentTimeline({ session, pendingDiffs: [], appliedDiffs: [] });
    const groups = items.filter((item) => item.kind === 'tool_group');
    expect(groups.map((group) => group.text)).toEqual(['Read 1 file, searched 1 time', 'Read 2 files, searched 1 time, ran 1 command']);
    expect(groups[1]).toMatchObject({ failed: 1, running: false });
    expect(items.map((item) => item.kind)).toEqual(['user_prompt', 'assistant_text', 'tool_group', 'assistant_text', 'tool_group', 'validation_summary']);
  });

  it('moves progress and set-up steps into collapsed run details, dropping noise', () => {
    const session = createSession();
    session.messages = [{ id: 'user-1', role: 'user', content: 'Fix the agent bar.', createdAt: session.createdAt }];
    session.toolCalls = [];
    session.verificationResults = [];
    session.runFeed = [
      {
        id: 'status-1',
        kind: 'progress',
        title: 'Waiting for model turn.',
        status: 'running',
        createdAt: session.createdAt + 1,
      },
      {
        id: 'tool-1',
        kind: 'tool',
        title: 'read_file failed',
        detail: 'File not found or unreadable: .agent/tests/run:1/result.test.ts',
        status: 'error',
        createdAt: session.createdAt + 2,
      },
      {
        id: 'status-2',
        kind: 'progress',
        title: 'Reviewing the agent timeline renderer.',
        status: 'running',
        createdAt: session.createdAt + 3,
      },
    ];

    const items = buildAgentTimeline({ session, pendingDiffs: [], appliedDiffs: [] });

    expect(items.some((item) => item.kind === 'assistant_text')).toBe(false);
    expect(items.find((item) => item.kind === 'run_details')).toMatchObject({
      lines: [expect.objectContaining({ text: 'Reviewing the agent timeline renderer.' })],
    });
    expect(items.some((item) => item.kind === 'error')).toBe(false);
    expect(items.some((item) => 'content' in item && item.content === 'Waiting for model turn.')).toBe(false);
    expect(items.some((item) => 'text' in item && item.text.includes('File not found'))).toBe(false);
  });

  it('keeps distinct messages, orders run details by time, and labels odd tool calls cleanly', () => {
    const session = createSession();
    const t = session.createdAt;
    session.messages = [
      { id: 'u1', role: 'user', content: 'Check the module.', createdAt: t },
      { id: 'a1', role: 'assistant', content: 'Found 3 issues in the module.', createdAt: t + 10 },
      { id: 'u2', role: 'user', content: 'And now?', createdAt: t + 20 },
      { id: 'a2', role: 'assistant', content: 'Found 5 issues in the module.', createdAt: t + 30 },
    ];
    session.verificationResults = [];
    session.toolCalls = [
      { id: 'r1', name: 'read_file', status: 'success', summary: '', input: {}, createdAt: t + 31, updatedAt: t + 31 },
      { id: 'r2', name: 'read_file', status: 'success', summary: '', input: {}, createdAt: t + 32, updatedAt: t + 32 },
      { id: 'r3', name: 'read_file', status: 'success', summary: '', input: { path: 'a.ts' }, createdAt: t + 33, updatedAt: t + 33 },
      { id: 'c1', name: 'run_command', status: 'success', summary: '', input: {}, createdAt: t + 34, updatedAt: t + 34 },
      { id: 'c2', name: 'run_command', status: 'success', summary: '', input: { command: 'npm test\n  --watch' }, createdAt: t + 35, updatedAt: t + 35 },
      { id: 'c3', name: 'run_command', status: 'success', summary: '', input: { command: '😀'.repeat(120) }, createdAt: t + 36, updatedAt: t + 36 },
      { id: 's1', name: 'classify_task', status: 'running', summary: '', input: {}, createdAt: t + 500, updatedAt: t + 500 },
    ];
    session.runFeed = [
      { id: 'f1', kind: 'progress', title: 'Planning change', createdAt: t + 100 },
      { id: 'f2', kind: 'progress', title: 'Reading files', createdAt: t + 130 },
    ];

    const items = buildAgentTimeline({ session, pendingDiffs: [], appliedDiffs: [] });
    expect(items.filter((item) => item.kind === 'assistant_text').map((item) => item.content)).toEqual([
      'Found 3 issues in the module.',
      'Found 5 issues in the module.',
    ]);
    const group = items.find((item) => item.kind === 'tool_group');
    expect(group?.text).toBe('Read 3 files, ran 3 commands');
    const labels = group?.calls.map((call) => call.label) ?? [];
    expect(labels[3]).toBe('Ran a command');
    expect(labels[4]).toBe('Ran npm test --watch');
    expect(labels[5]!.endsWith('…')).toBe(true);
    expect(labels[5]).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    const details = items.find((item) => item.kind === 'run_details');
    expect(details?.lines.map((line) => line.text)).toEqual(['Planning change', 'Reading files', 'classify task']);
    expect(details?.lines[2]?.status).toBe('running');
  });

  it('shows blocked-run messages in the model\'s own words, without tool-call syntax (keyword-gate audit #1)', () => {
    const session = createSession();
    session.toolCalls = [];
    session.verificationResults = [];
    session.messages = [
      { id: 'user-1', role: 'user', content: 'Fix the agent panel.', createdAt: session.createdAt },
      {
        id: 'assistant-1',
        role: 'assistant',
        content:
          'attempt_completion(success=false, summary="Read the approved plan, but validation was blocked because npm run typecheck failed with spawn ... ENOENT. No source files were modified.")',
        createdAt: session.createdAt + 1,
      },
      {
        id: 'assistant-2',
        role: 'assistant',
        content:
          'I couldn’t complete verification because the workspace command runner is nonfunctional here: every attempted command fails with spawn ... ENOENT. No source files were modified.',
        createdAt: session.createdAt + 2,
      },
      {
        id: 'assistant-3',
        role: 'assistant',
        content: 'The workspace is still unable to spawn commands, so I cannot make or verify any repository change. No files were modified.',
        createdAt: session.createdAt + 3,
      },
      {
        id: 'assistant-4',
        role: 'assistant',
        content:
          'Subagent failed: refactorer: Reviewed the current workspace evidence, but this run is constrained to suggest-only review and source edits are blocked.',
        createdAt: session.createdAt + 4,
      },
    ];

    const items = buildAgentTimeline({ session, pendingDiffs: [], appliedDiffs: [] });
    const text = items.map((item) => ('content' in item ? item.content : 'text' in item ? item.text : '')).join('\n');

    expect(text).toContain('Read the approved plan, but validation was blocked because npm run typecheck failed');
    expect(text).toContain('Refactorer reported: Reviewed the current workspace evidence');
    expect(text).not.toMatch(/attempt_completion|success=false|summary=/);
    expect(text).not.toMatch(/commands cannot start in this workspace/);
  });
});

describe('run failure notices', () => {
  it('ends the steps of a run that stopped, also after the conversation went on, and not the steps of the run after it', () => {
    const session = createSession();
    const t = session.createdAt;
    const open = { ...session.toolCalls[0]!, status: 'running' as const };
    session.toolCalls = [{ ...open, id: 'old', createdAt: t + 20 }, { ...open, id: 'new', createdAt: t + 50 }];
    session.messages = [
      ...session.messages,
      { id: 'sys-stop', role: 'system', content: '⚠ Interrupted: the server stopped before this run finished.', createdAt: t + 30 },
      { id: 'user-2', role: 'user', content: 'Go on.', createdAt: t + 40 },
    ];
    const groups = buildAgentTimeline({ session, pendingDiffs: [], appliedDiffs: [] }).filter((item) => item.kind === 'tool_group');
    expect(groups.map((group) => group.kind === 'tool_group' && [group.running, group.failed])).toEqual([[false, 1], [true, 0]]);
  });

  it('shows the reason a run stopped (the "⚠" notice failRun adds), not just "Run stopped with an error"', () => {
    const session = createSession();
    const t = session.createdAt;
    session.messages = [
      ...session.messages,
      { id: 'sys-fail', role: 'system', content: '⚠ freerouter unavailable (400 The upstream rejected this request)', createdAt: t + 30 },
      { id: 'sys-limit', role: 'system', content: '⚠ Too many runs are active (2 of 2). Wait for one to finish.', createdAt: t + 31 },
      { id: 'sys-context', role: 'system', content: 'Fresh Start upload loaded 2 planning file(s).', createdAt: t + 32 },
    ];
    const items = buildAgentTimeline({ session, pendingDiffs: [], appliedDiffs: [] });
    const errors = items.filter((item) => item.kind === 'error');
    expect(errors).toEqual([expect.objectContaining({ text: 'freerouter unavailable (400 The upstream rejected this request)' })]);
    // The run-limit refusal has its own notice, and model context is not a notice.
    expect(items.some((item) => 'text' in item && /Too many runs|Fresh Start/.test(item.text))).toBe(false);
  });

  // Live UI bugs: the same change was drawn twice (a pending card beside the model's text, then again as applied), and after "Confirm &
  // validate" the card stayed PENDING until Accept. The history entry, the live pending diff and the applied record are three views
  // of one change, so a file has one card, the furthest along.
  describe('one card per changed file', () => {
    const unifiedDiff = '@@ -1 +1 @@\n-old\n+new';
    const pendingDiff = {
      diffId: 'diff-1',
      filePath: 'backend/reset.py',
      oldContent: 'old',
      newContent: 'new',
      unifiedDiff,
      hunks: splitUnifiedDiffIntoHunks(unifiedDiff, 'old', 'new'),
      hunkStatus: {},
    };
    const history = (status: 'pending' | 'applied', patchId = 'patch-1') => ({
      patchId, batchId: 'b1', filePath: 'backend/reset.py', mode: 'proposed' as const, status, added: 1, removed: 1, hunks: 1, diff: unifiedDiff, createdAt: 1_800_000_000_100,
    });
    const cards = (items: ReturnType<typeof buildAgentTimeline>) => items.filter((item) => item.kind === 'patch_card');

    it('shows the live pending diff once when the history holds the same proposal', () => {
      const session = { ...createSession(), patchHistory: [history('pending')] };
      const items = buildAgentTimeline({ session, pendingDiffs: [pendingDiff], appliedDiffs: [] });
      expect(cards(items)).toHaveLength(1);
      expect(cards(items)[0]).toMatchObject({ status: 'pending', diffId: 'diff-1' });
    });

    it('shows only the applied card once the change is applied, not a pending one beside it', () => {
      const session = { ...createSession(), patchHistory: [history('pending')] };
      const items = buildAgentTimeline({ session, pendingDiffs: [], appliedDiffs: [{ filePath: 'backend/reset.py', beforeContent: 'old', afterContent: 'new', acceptedAt: 1_800_000_000_500 }] as never });
      expect(cards(items)).toHaveLength(1);
      expect(cards(items)[0]).toMatchObject({ status: 'applied' });
    });

    it('does not draw an applied change a second time from the applied record when the history describes it', () => {
      const session = { ...createSession(), patchHistory: [history('applied')] };
      const items = buildAgentTimeline({ session, pendingDiffs: [], appliedDiffs: [{ filePath: 'backend/reset.py', beforeContent: 'old', afterContent: 'new', acceptedAt: 1_800_000_000_500 }] as never });
      expect(cards(items)).toHaveLength(1);
      expect(cards(items)[0]).toMatchObject({ status: 'applied', hunks: 1, diff: unifiedDiff });
    });

    it('keeps cards for different files and a second change to a file that is applied', () => {
      const session = { ...createSession(), patchHistory: [history('applied', 'p-a'), { ...history('pending', 'p-b'), filePath: 'other.py' }] };
      const items = buildAgentTimeline({ session, pendingDiffs: [{ ...pendingDiff, diffId: 'diff-2', filePath: 'third.py' }], appliedDiffs: [] });
      expect(cards(items).map((item) => (item as { filePath: string }).filePath).sort()).toEqual(['backend/reset.py', 'other.py', 'third.py']);
    });
  });
});

describe('applied change cards', () => {
  it('count the lines that really changed', () => {
    const before = Array.from({ length: 40 }, (_, i) => `line ${i}`);
    const after = [...before];
    after[2] = 'changed';
    after.splice(30, 1, 'x', 'y', 'z');
    const items = buildAgentTimeline({ session: { ...createSession(), patchHistory: [] }, pendingDiffs: [], appliedDiffs: [
      { filePath: 'src/a.ts', beforeContent: before.join('\n'), afterContent: after.join('\n'), acceptedAt: 1 },
      { filePath: 'src/new.ts', beforeContent: '', afterContent: 'one\ntwo', acceptedAt: 2 },
    ] });
    const cards = JSON.stringify(items);
    expect(cards).toMatch(/"filePath":"src\/a.ts"[^}]*"added":4,"removed":2,"hunks":2/);
    expect(cards).toMatch(/"filePath":"src\/new.ts"[^}]*"added":2,"removed":0,"hunks":1/);
  });
});

describe('a picture the image tool saved', () => {
  const call = (over: Record<string, unknown>) => ({
    id: 'c1', name: 'image_gen', status: 'success', summary: '', output: 'Saved x.png (model).', createdAt: 1, updatedAt: 1, input: { path: 'x.png' }, ...over,
  }) as unknown as CodeSpaceAgentSession['toolCalls'][number];

  it('takes the saved path from the tool data, so names with spaces, brackets and accents still show a card', async () => {
    const { describeToolCall } = await import('../agentTimeline');
    for (const name of ['images/my fox.png', 'art/fox [v2] café.webp', 'a/b/c.jpeg']) {
      expect(describeToolCall(call({ saved: [name] })).picturePath).toBe(name);
    }
  });

  it('shows no card for a file that is not a picture, or for a tool that saved nothing', async () => {
    const { describeToolCall } = await import('../agentTimeline');
    expect(describeToolCall(call({ saved: ['notes/run.sh'] })).picturePath).toBeUndefined();
    expect(describeToolCall(call({ saved: undefined, output: 'Saved images/fox.png (model).' })).picturePath).toBeUndefined();
  });

  it('gives the line of a picture call the job it started, so the chat can show its progress', async () => {
    const { describeToolCall } = await import('../agentTimeline');
    expect(describeToolCall(call({ jobId: 'job1234567', status: 'running' })).jobId).toBe('job1234567');
    expect(describeToolCall(call({ name: 'read_file', jobId: 'job1234567' })).jobId).toBeUndefined();
  });
});
