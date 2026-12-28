// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { DECLINED_REASON, EXIT, ExecState, NOBODY_HERE, parseExecArgs, runExec, summarise, type ExecDeps, type ExecOptions } from '../exec';

// Parity build, headless runs (Claude Code `-p`, Codex `exec`, OpenCode `run`). The client talks to the same agent
// stream as the browser, and a run that needs an approval nobody can give stops with exit code 3.

const parse = (args: string[], stdin?: string) => parseExecArgs(args, {}, '/work/project', stdin);
const ok = (args: string[], stdin?: string): ExecOptions => {
  const result = parse(args, stdin);
  if (!result.ok) throw new Error('error' in result ? result.error : 'help');
  return result.options;
};

describe('arguments', () => {
  it('takes the prompt from the words, with sensible defaults', () => {
    const options = ok(['fix', 'the', 'login bug']);
    expect(options).toMatchObject({ prompt: 'fix the login bug', mode: 'code', outputFormat: 'text', onApproval: 'fail', cwd: '/work/project', timeoutSeconds: 1800 });
    expect(options.baseUrl).toBe('http://127.0.0.1:3000');
  });

  it('reads the prompt from standard input with -, and the server from the environment', () => {
    expect(ok(['-'], '  explain this repo\n').prompt).toBe('explain this repo');
    const result = parseExecArgs(['x'], { CODOPTIC_URL: 'http://localhost:4000/' }, '/w');
    expect(result.ok && result.options.baseUrl).toBe('http://localhost:4000');
    expect(parse(['-'], '   ').ok).toBe(false);
  });

  it('accepts options before or after the prompt, and --name=value', () => {
    const options = ok(['--mode=ask', 'what is this', '--output-format', 'stream-json', '--cwd', '../other', '--autonomy', 'sandbox_autonomy', '--timeout', '60', '--max-tool-calls', '5', '--on-approval', 'wait', '--verbose']);
    expect(options).toMatchObject({ prompt: 'what is this', mode: 'ask', outputFormat: 'stream-json', cwd: '/work/other', autonomy: 'sandbox_autonomy', timeoutSeconds: 60, maxToolCalls: 5, onApproval: 'wait', verbose: true });
    expect(ok(['--add-dir', '../lib', '--add-dir=/tmp/docs', 'look']).extraDirs).toEqual(['/work/lib', '/tmp/docs']);
    expect(ok(['--worktree', 'look']).worktree).toBe(true);
    expect(ok(['--json-schema', '{"type":"object"}', 'look']).jsonSchemaRaw).toBe('{"type":"object"}');
  });

  it('refuses what it does not understand instead of guessing', () => {
    for (const args of [[], ['--mode', 'fast', 'x'], ['--autonomy', 'yolo', 'x'], ['--output-format', 'xml', 'x'], ['--timeout', '0', 'x'], ['--max-tool-calls', '0', 'x'], ['--bogus', 'x'], ['--cwd', '--mode', 'ask', 'x'], ['--base-url', 'ftp://x', 'x'], ['--session', 'bad id!', 'x'], ['--model']]) {
      expect(parse(args).ok, JSON.stringify(args)).toBe(false);
    }
    expect(parse(['--help'])).toEqual({ ok: false, help: true });
  });
});

describe('reading events', () => {
  it('collects the answer, tool calls, spend and the final status, and ignores the runtime\'s own setup steps', () => {
    const state = new ExecState();
    expect(state.consume({ type: 'tool_start', tool: 'classify_task' })).toBeNull();
    expect(state.consume({ type: 'tool_start', toolCallId: 't1', tool: 'read_file', input: { path: 'a.ts' } })).toMatchObject({ type: 'tool_use', tool: 'read_file' });
    expect(state.consume({ type: 'tool_result', toolCallId: 't1', tool: 'read_file', output: 'ok' })).toMatchObject({ type: 'tool_result', is_error: false });
    state.consume({ type: 'tool_start', tool: 'edit_file' });
    state.consume({ type: 'tool_result', tool: 'edit_file', error: 'old_text not found' });
    expect(state.consume({ type: 'text_delta', delta: 'Done. ' })).toEqual({ type: 'text', delta: 'Done. ' });
    state.consume({ type: 'text_delta', delta: 'All fixed.' });
    state.consume({ type: 'structured_event', event: { type: 'spend.updated', runId: 'run:1', payload: { usd: 0.5, inputTokens: 100, outputTokens: 20, calls: 3 } } });
    state.consume({ type: 'structured_event', event: { type: 'snapshot.created', runId: 'run:1', payload: { snapshotId: 'a'.repeat(40) } } });
    state.consume({ type: 'structured_event', event: { type: 'run.completed', runId: 'run:1', payload: {} } });
    expect(state).toMatchObject({ text: 'Done. All fixed.', runId: 'run:1', stop: 'run.completed', toolErrors: 1, costUsd: 0.5, tokensIn: 100, snapshotId: 'a'.repeat(40) });
    expect(state.tools.map((item) => [item.tool, item.ok])).toEqual([['read_file', true], ['edit_file', false]]);
    expect(state.completed).toBe(true);
  });

  it('is not complete when the agent reported an error, or the run failed', () => {
    const failedRun = new ExecState();
    failedRun.consume({ type: 'structured_event', event: { type: 'run.failed', runId: 'r', payload: { error: 'model refused' } } });
    expect(failedRun.completed).toBe(false);
    expect(failedRun.errorMessage).toBe('model refused');
    const errored = new ExecState();
    errored.consume({ type: 'agent_error', message: 'The run limit is reached' });
    errored.consume({ type: 'structured_event', event: { type: 'run.completed', runId: 'r', payload: {} } });
    expect(errored.completed).toBe(false);
  });

  it('turns the summary into one exit code per outcome', () => {
    const options = ok(['x']);
    const done = new ExecState();
    done.stop = 'run.completed';
    expect(summarise(done, options, 'done', 0, 10).exit_code).toBe(EXIT.ok);
    expect(summarise(new ExecState(), options, 'done', 0, 10).exit_code).toBe(EXIT.failed);
    expect(summarise(new ExecState(), options, 'timeout', 0, 10).exit_code).toBe(EXIT.timeout);
    expect(summarise(new ExecState(), options, 'connection', 0, 10, 'no route').exit_code).toBe(EXIT.connection);
    const asked = new ExecState();
    asked.approvals.push({ toolCallId: 'c1', tool: 'run_command', reason: 'needs approval' });
    asked.stop = 'run.completed';
    expect(summarise(asked, options, 'done', 0, 10)).toMatchObject({ subtype: 'approval_required', exit_code: EXIT.approval, permission_denials: [{ tool: 'run_command', tool_call_id: 'c1' }] });
    // With --on-approval wait, a run that finished after being answered is a normal result.
    expect(summarise(asked, { ...options, onApproval: 'wait' }, 'done', 0, 10).exit_code).toBe(EXIT.ok);
  });
});

// ---- the whole command against a fake server -----------------------------------------------------------------

function sse(events: unknown[]): Response {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      for (const event of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      controller.close();
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const structured = (type: string, payload: Record<string, unknown> = {}) => ({ type: 'structured_event', event: { type, runId: 'run:9', payload } });

function harness(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; body: Record<string, unknown> | null; headers: Record<string, string> }> = [];
  const out: string[] = [];
  const err: string[] = [];
  const deps: ExecDeps = {
    fetch: (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      calls.push({ url: String(input), body: typeof init.body === 'string' ? JSON.parse(init.body) : null, headers: init.headers as Record<string, string> });
      return handler(String(input), init);
    }) as typeof fetch,
    now: (() => { let t = 1000; return () => (t += 5); })(),
    stdout: (text) => void out.push(text),
    stderr: (text) => void err.push(text),
    headers: () => ({ Authorization: 'Bearer test-token' }),
    creds: { providerId: 'freerouter', apiKey: '', model: 'test-model' },
  };
  return { calls, out, err, deps };
}

describe('codoptic exec against a server', () => {
  it('prints the answer in text mode, sends the headless header and the token, and exits 0', async () => {
    const h = harness(() => sse([{ type: 'text_delta', delta: 'Hello ' }, { type: 'text_delta', delta: 'there' }, structured('run.completed')]));
    const code = await runExec(ok(['--cwd', '/work/proj', 'say hi']), h.deps);
    expect(code).toBe(0);
    expect(h.out.join('')).toBe('Hello there\n');
    expect(h.err.join('')).toBe('');
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.url).toBe('http://127.0.0.1:3000/api/code-space/agent');
    expect(h.calls[0]!.headers).toMatchObject({ 'x-codoptic-client': 'headless', Authorization: 'Bearer test-token' });
    expect(h.calls[0]!.body).toMatchObject({ projectRoot: '/work/proj', projectName: 'proj', mode: 'code', model: 'test-model', providerId: 'freerouter', messages: [{ role: 'user', content: 'say hi' }] });
    expect(h.calls[0]!.body).not.toHaveProperty('autonomy');
  });

  it('runs in its own copy when --worktree is given', async () => {
    const h = harness(() => sse([structured('run.completed')]));
    await runExec(ok(['--worktree', 'look']), h.deps);
    expect(h.calls[0]!.body).toMatchObject({ ownCopy: true });
  });

  it('asks for JSON matching --json-schema, and fails when the answer does not', async () => {
    const schema = '{"type":"object","required":["ok"],"properties":{"ok":{"type":"boolean"}}}';
    const good = harness(() => sse([{ type: 'text_delta', delta: '{"ok":true}' }, structured('run.completed')]));
    expect(await runExec(ok(['--json-schema', schema, '--output-format', 'json', 'q']), good.deps)).toBe(0);
    expect(good.calls[0]!.body).toMatchObject({ jsonSchema: { type: 'object', required: ['ok'] } });
    expect(JSON.parse(good.out.join(''))).toMatchObject({ structured_output: { ok: true } });
    const bad = harness(() => sse([{ type: 'text_delta', delta: 'not json' }, structured('run.completed')]));
    expect(await runExec(ok(['--json-schema', schema, 'q']), bad.deps)).toBe(EXIT.failed);
  });

  it('tells the caller which run it was, so `codoptic rewind` can go back to its start', async () => {
    const seen: Array<{ runId: string; snapshotId: string }> = [];
    const h = harness(() => sse([structured('snapshot.created', { snapshotId: 'a'.repeat(40) }), structured('run.completed')]));
    await runExec(ok(['say hi']), { ...h.deps, onRun: (info) => void seen.push(info) });
    expect(seen).toEqual([{ runId: 'run:9', snapshotId: 'a'.repeat(40) }]);
  });

  it('passes --autonomy, --mode, --model and --max-tool-calls through', async () => {
    const h = harness(() => sse([structured('run.completed')]));
    await runExec(ok(['--autonomy', 'auto_safe_tools', '--mode', 'ask', '--model', 'm2', '--max-tool-calls', '7', 'q']), h.deps);
    expect(h.calls[0]!.body).toMatchObject({ autonomy: 'auto_safe_tools', mode: 'ask', model: 'm2', maxToolCalls: 7 });
  });

  it('writes one JSON object per line in stream-json, ending with the result', async () => {
    const h = harness(() => sse([
      { type: 'tool_start', toolCallId: 't1', tool: 'read_file', input: { path: 'a' } },
      { type: 'tool_result', toolCallId: 't1', tool: 'read_file', output: 'x' },
      { type: 'text_delta', delta: 'ok' },
      structured('run.completed'),
    ]));
    const code = await runExec(ok(['--output-format', 'stream-json', 'x']), h.deps);
    expect(code).toBe(0);
    const lines = h.out.join('').trim().split('\n').map((line) => JSON.parse(line));
    expect(lines.map((line) => line.type)).toEqual(['system', 'tool_use', 'tool_result', 'text', 'result']);
    expect(lines[0]).toMatchObject({ subtype: 'init', model: 'test-model' });
    expect(lines.at(-1)).toMatchObject({ subtype: 'success', result: 'ok', num_tool_calls: 1, run_id: 'run:9', exit_code: 0, is_error: false });
  });

  it('prints a single JSON result with --output-format json', async () => {
    const h = harness(() => sse([{ type: 'text_delta', delta: 'answer' }, structured('run.completed')]));
    await runExec(ok(['--output-format', 'json', 'x']), h.deps);
    const lines = h.out.join('').trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({ type: 'result', subtype: 'success', result: 'answer' });
  });

  it('declines an approval at once with a reason, lets the run go on, and exits 3 naming what was declined', async () => {
    const h = harness((url) => url.endsWith('/reject')
      ? new Response('{}', { status: 200 })
      : sse([structured('tool.approval.required', { toolCallId: 'call-7', tool: 'run_command', reason: 'Runs a shell command that needs approval.', input: { command: 'rm -rf build' } }), { type: 'text_delta', delta: 'Did the rest without it.' }, structured('run.completed')]));
    const code = await runExec(ok(['--output-format', 'json', 'clean up']), h.deps);
    expect(code).toBe(EXIT.approval);
    expect(h.calls.map((call) => call.url)).toEqual(['http://127.0.0.1:3000/api/code-space/agent', 'http://127.0.0.1:3000/api/code-space/tool-calls/call-7/reject']);
    expect(h.calls[1]!.body).toEqual({ reason: DECLINED_REASON });
    const result = JSON.parse(h.out.join('').trim());
    expect(result).toMatchObject({ subtype: 'approval_required', exit_code: 3, is_error: true, permission_denials: [{ tool: 'run_command', tool_call_id: 'call-7' }] });
    expect(result.result).toBe('Did the rest without it.');
  });

  it('a run that cannot decline the approval is cancelled and fails, rather than parking for ten minutes', async () => {
    const h = harness((url) => url.endsWith('/cancel') || url.endsWith('/reject')
      ? new Response('{}', { status: url.endsWith('/reject') ? 500 : 200 })
      : sse([structured('tool.approval.required', { toolCallId: 'call-8', tool: 'run_command' }), structured('run.completed')]));
    const code = await runExec(ok(['x']), h.deps);
    expect(code).toBe(EXIT.connection);
    expect(h.calls.map((call) => call.url).at(-1)).toBe('http://127.0.0.1:3000/api/code-space/runs/run%3A9/cancel');
    expect(h.err.join('')).toContain('could not decline the approval');
  });

  it('does not stop for a trust question, which never holds the run (found by the G1 bench)', async () => {
    for (const tool of ['trust_workspace', 'trust_hooks']) {
      const h = harness(() => sse([structured('tool.approval.required', { toolCallId: 'trust:1', tool, reason: 'This folder has instruction files.' }), { type: 'text_delta', delta: 'finished' }, structured('run.completed')]));
      const code = await runExec(ok(['--output-format', 'json', 'x']), h.deps);
      expect(code, tool).toBe(0);
      expect(h.calls, tool).toHaveLength(1); // no cancel call
      expect(JSON.parse(h.out.join('').trim()), tool).toMatchObject({ subtype: 'success', permission_denials: [] });
    }
  });

  it('does not stop for an MCP server approval, or a notice that carries no call to approve (QA F9)', async () => {
    const cases: Array<Record<string, unknown>> = [
      { toolCallId: 'mcp:1', tool: 'approve_mcp_server', reason: 'A repository MCP server wants to start.' },
      { toolCallId: '', tool: 'edit_file', reason: 'Propose-only edit notice' },
      { tool: 'edit_file', reason: 'No call id at all' },
    ];
    for (const payload of cases) {
      const h = harness(() => sse([structured('tool.approval.required', payload), { type: 'text_delta', delta: 'finished' }, structured('run.completed')]));
      const code = await runExec(ok(['--output-format', 'json', 'x']), h.deps);
      expect(code, String(payload.tool)).toBe(0);
      expect(h.calls, String(payload.tool)).toHaveLength(1);
    }
  });

  it('says which repository items were not loaded because they are untrusted (QA F10)', async () => {
    const h = harness(() =>
      sse([
        structured('tool.approval.required', { toolCallId: 'trust:1', tool: 'trust_workspace', reason: 'This folder has instruction files.', input: { root: '/work/proj', instructionHash: 'abc' } }),
        structured('tool.approval.required', { toolCallId: 'trust:2', tool: 'trust_hooks', reason: 'This folder has command hooks.', input: { root: '/work/proj', digest: 'def' } }),
        structured('tool.approval.required', { toolCallId: 'mcp:1', tool: 'approve_mcp_server', reason: 'A repository MCP server wants to start.', input: { name: 'db' } }),
        { type: 'text_delta', delta: 'finished' },
        structured('run.completed'),
      ]),
    );
    const code = await runExec(ok(['--output-format', 'json', 'x']), h.deps);
    expect(code).toBe(0);
    const result = JSON.parse(h.out.join('').trim());
    expect(result.skipped_untrusted).toEqual([
      { kind: 'instructions', reason: 'This folder has instruction files.' },
      { kind: 'hooks', reason: 'This folder has command hooks.' },
      { kind: 'mcp_server', reason: 'A repository MCP server wants to start.' },
    ]);
    // The text format tells a person on standard error and leaves the answer on standard output clean.
    const text = harness(() => sse([structured('tool.approval.required', { toolCallId: 'trust:1', tool: 'trust_workspace', reason: 'This folder has instruction files.' }), { type: 'text_delta', delta: 'finished' }, structured('run.completed')]));
    await runExec(ok(['x']), text.deps);
    expect(text.out.join('')).toBe('finished\n');
    expect(text.err.join('')).toMatch(/not loaded.*untrusted.*instruction files.*--trust-workspace/is);
  });

  it('--trust-workspace records trust for the folder the server asked about, so the next run loads it (QA, no auto-trust)', async () => {
    const granted: Array<{ tool: string; input: Record<string, unknown> }> = [];
    const h = harness(() => sse([structured('tool.approval.required', { toolCallId: 'trust:1', tool: 'trust_workspace', input: { root: '/work/proj', instructionHash: 'abc' } }), { type: 'text_delta', delta: 'finished' }, structured('run.completed')]));
    h.deps.grantTrust = async (tool, input) => void granted.push({ tool, input });
    expect(await runExec(ok(['--trust-workspace', 'x']), h.deps)).toBe(0);
    expect(granted).toEqual([{ tool: 'trust_workspace', input: { root: '/work/proj', instructionHash: 'abc' } }]);
    expect(h.err.join('')).toMatch(/trusted/i);
    // Without the flag nothing is granted.
    const plain = harness(() => sse([structured('tool.approval.required', { toolCallId: 'trust:1', tool: 'trust_workspace', input: { root: '/work/proj', instructionHash: 'abc' } }), structured('run.completed')]));
    const never: unknown[] = [];
    plain.deps.grantTrust = async (...args) => void never.push(args);
    await runExec(ok(['x']), plain.deps);
    expect(never).toEqual([]);
  });

  it('--trust-workspace never grants a hooks or MCP question: those stay a decision made in the browser', async () => {
    const granted: string[] = [];
    const h = harness(() => sse([structured('tool.approval.required', { toolCallId: 'trust:2', tool: 'trust_hooks', input: { root: '/work/proj', digest: 'def' } }), structured('tool.approval.required', { toolCallId: 'mcp:1', tool: 'approve_mcp_server', input: { name: 'db' } }), structured('run.completed')]));
    h.deps.grantTrust = async (tool) => void granted.push(tool);
    await runExec(ok(['--trust-workspace', 'x']), h.deps);
    expect(granted).toEqual([]);
  });

  it('with --on-approval wait, keeps the run going', async () => {
    const h = harness(() => sse([structured('tool.approval.required', { toolCallId: 'c', tool: 'run_command' }), { type: 'text_delta', delta: 'finished' }, structured('run.completed')]));
    const code = await runExec(ok(['--on-approval', 'wait', 'x']), h.deps);
    expect(code).toBe(0);
    expect(h.calls).toHaveLength(1);
    expect(h.out.join('')).toBe('finished\n');
  });

  it('exits 1 and says why when the run fails, in text mode on standard error', async () => {
    const h = harness(() => sse([{ type: 'agent_error', message: 'Provider rate limit' }, structured('run.failed', { error: 'Provider rate limit' })]));
    const code = await runExec(ok(['x']), h.deps);
    expect(code).toBe(1);
    expect(h.out.join('')).toBe('');
    expect(h.err.join('')).toContain('Provider rate limit');
  });

  it('confirms the diff gate the run parks at, as a headless client must', async () => {
    const h = harness((url) => url.endsWith('/validate')
      ? sse([{ type: 'text_delta', delta: 'validated' }, structured('run.completed')])
      : sse([{ type: 'diff_confirmation_required', runId: 'run:9', awaitingConfirmation: true }, structured('run.paused')]));
    const code = await runExec(ok(['x']), h.deps);
    expect(code).toBe(0);
    expect(h.calls[1]!.url).toBe('http://127.0.0.1:3000/api/code-space/runs/validate');
    expect(h.calls[1]!.body).toMatchObject({ runId: 'run:9', decision: 'confirm' });
  });

  it('exits 4 when the server is refused, unauthorised or unreachable', async () => {
    const refused = harness(() => new Response('nope', { status: 401 }));
    expect(await runExec(ok(['x']), refused.deps)).toBe(EXIT.connection);
    expect(refused.err.join('')).toMatch(/token/i);
    const down = harness(() => { throw new TypeError('fetch failed'); });
    expect(await runExec(ok(['x']), down.deps)).toBe(EXIT.connection);
    expect(down.err.join('')).toMatch(/could not reach http:\/\/127\.0\.0\.1:3000/i);
  });

  it('cancels the run and exits 124 when it takes longer than the timeout', async () => {
    const h = harness((url, init) => {
      if (url.endsWith('/cancel')) return new Response('{}');
      const encoder = new TextEncoder();
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(structured('run.started'))}\n\n`));
          init.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
        },
      }));
    });
    const code = await runExec({ ...ok(['x']), timeoutSeconds: 0.05 }, h.deps);
    expect(code).toBe(EXIT.timeout);
    expect(h.calls.some((call) => call.url.endsWith('/cancel'))).toBe(true);
    expect(h.err.join('')).toMatch(/cancelled/);
  });
});

describe('the server address (QA pass 3 X2: the model key and API token go to that host)', () => {
  const parseWith = (args: string[], env: Record<string, string | undefined> = {}) => parseExecArgs(args, env, '/work/project');

  it.each([
    'http://127.0.0.1:3000',
    'http://localhost:3201',
    'http://[::1]:3000',
    'http://127.5.6.7:8080',
    'http://dev.localhost:3000',
    'https://localhost',
  ])('%s is local and accepted', (url) => {
    expect(parseWith(['x', '--base-url', url]).ok).toBe(true);
  });

  it.each([
    'https://codoptic.example.com',
    'http://192.168.1.20:3000',
    'http://10.0.0.5:3000',
    'http://evil.localhost.example.com',
    'http://127.0.0.1.evil.com',
    'http://0.0.0.0:3000',
  ])('%s is refused without --allow-remote, and the message names the flag', (url) => {
    const result = parseWith(['x', '--base-url', url]);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).toContain('--allow-remote');
  });

  it('--allow-remote accepts a remote server', () => {
    const result = parseWith(['x', '--base-url', 'https://codoptic.example.com', '--allow-remote']);
    expect(result.ok).toBe(true);
  });

  it('the same check applies to the address CODOPTIC_URL sets', () => {
    expect(parseWith(['x'], { CODOPTIC_URL: 'https://codoptic.example.com' }).ok).toBe(false);
    expect(parseWith(['x', '--allow-remote'], { CODOPTIC_URL: 'https://codoptic.example.com' }).ok).toBe(true);
    expect(parseWith(['x'], { CODOPTIC_URL: 'http://localhost:4000/' }).ok).toBe(true);
  });

  it('a credential-carrying address is refused', () => {
    expect(parseWith(['x', '--base-url', 'http://user:pass@127.0.0.1:3000']).ok).toBe(false);
  });
});

describe('a run that stops to ask a question (QA pass 3 X1)', () => {
  const questions = [
    {
      id: 'q1',
      question: 'Which database should the report read from?',
      choices: ['Postgres', 'SQLite'],
      options: [{ label: 'Postgres', description: 'the production copy' }, { label: 'SQLite', description: 'the local file' }],
    },
    { id: 'q2', question: 'Keep the old endpoint?', choices: ['Yes', 'No'] },
  ];
  const asked = () => sse([
    { type: 'text_delta', delta: 'I need two answers first. ' },
    { type: 'clarifying_questions_created', questions },
    { type: 'text_delta', delta: 'Pick an answer below (or type your own) and I will carry on from here.' },
    structured('run.completed', { status: 'awaiting_review', phase: 'awaiting_clarification' }),
  ]);

  it('does not report success: it exits 5, prints the questions with their options, and says how to answer', async () => {
    const h = harness(() => asked());
    const code = await runExec(ok(['--session', 'cli-s1', 'build the report']), h.deps);
    expect(code).toBe(EXIT.question);
    expect(EXIT.question).toBe(5);
    const text = h.out.join('');
    expect(text).toContain('Which database should the report read from?');
    expect(text).toContain('Postgres');
    expect(text).toContain('the production copy');
    expect(text).toContain('Keep the old endpoint?');
    expect(text).toContain('--session cli-s1');
    expect(text).not.toContain('Pick an answer below');
  });

  it('puts the questions in the JSON result', async () => {
    const h = harness(() => asked());
    const code = await runExec(ok(['--output-format', 'json', '--session', 'cli-s2', 'x']), h.deps);
    expect(code).toBe(5);
    const result = JSON.parse(h.out.join('').trim());
    expect(result).toMatchObject({ subtype: 'needs_answer', exit_code: 5, is_error: true, session_id: 'cli-s2' });
    expect(result.questions).toEqual([
      { question: 'Which database should the report read from?', options: [{ label: 'Postgres', description: 'the production copy' }, { label: 'SQLite', description: 'the local file' }] },
      { question: 'Keep the old endpoint?', options: [{ label: 'Yes' }, { label: 'No' }] },
    ]);
    expect(result.result).not.toContain('Pick an answer below');
  });

  it('streams a question line in stream-json', async () => {
    const h = harness(() => asked());
    await runExec(ok(['--output-format', 'stream-json', 'x']), h.deps);
    const lines = h.out.join('').trim().split('\n').map((line) => JSON.parse(line));
    expect(lines.some((line) => line.type === 'question' && line.questions.length === 2)).toBe(true);
    expect(lines.at(-1)).toMatchObject({ type: 'result', subtype: 'needs_answer' });
  });

  it('answers the question once with "nobody is here", and the run goes on to finish (exit 0)', async () => {
    let turn = 0;
    const h = harness(() => (turn++ === 0 ? asked() : sse([{ type: 'text_delta', delta: 'Assumed Postgres.' }, structured('run.completed')])));
    const code = await runExec(ok(['--output-format', 'json', '--session', 'cli-s3', 'build the report']), h.deps);
    expect(code).toBe(EXIT.ok);
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]!.body).toMatchObject({ sessionId: 'cli-s3', messages: [{ role: 'user', content: NOBODY_HERE }] });
    const result = JSON.parse(h.out.join('').trim());
    expect(result).toMatchObject({ subtype: 'success', exit_code: 0, result: 'I need two answers first. Assumed Postgres.' });
    expect(result.auto_answered_questions.map((item: { question: string }) => item.question)).toEqual(['Which database should the report read from?', 'Keep the old endpoint?']);
  });

  it('a question asked again after the default answer is a real stop (exit 5)', async () => {
    const h = harness(() => asked());
    expect(await runExec(ok(['x']), h.deps)).toBe(EXIT.question);
    expect(h.calls).toHaveLength(2);
  });

  it('an ordinary run with no question still succeeds', async () => {
    const h = harness(() => sse([{ type: 'text_delta', delta: 'done' }, structured('run.completed')]));
    expect(await runExec(ok(['x']), h.deps)).toBe(0);
  });
});

// QA pass 3 X6: the server's spend.updated payload is { inputTokens, outputTokens, usd, calls }; the client read costUsd, tokensIn and
// tokensOut, so cost and tokens were never reported. A free model costs $0, and its tokens still count toward a ceiling.
describe('tokens and cost in the result (QA pass 3 X6)', () => {
  const spend = (payload: Record<string, unknown>) => {
    const state = new ExecState();
    state.consume({ type: 'structured_event', event: { type: 'spend.updated', runId: 'run:1', payload } });
    state.consume({ type: 'structured_event', event: { type: 'run.completed', runId: 'run:1', payload: {} } });
    return summarise(state, ok(['x']), 'done', 0, 10);
  };

  it('reports tokens and a cost of zero for a free model', () => {
    expect(spend({ inputTokens: 1200, outputTokens: 80, usd: 0, calls: 4 })).toMatchObject({ tokens_in: 1200, tokens_out: 80, cost_usd: 0 });
  });
  it('reports the last snapshot, since the server sends running totals', () => {
    const state = new ExecState();
    state.consume({ type: 'structured_event', event: { type: 'spend.updated', runId: 'run:1', payload: { inputTokens: 10, outputTokens: 1, usd: 0.1, calls: 1 } } });
    state.consume({ type: 'structured_event', event: { type: 'spend.updated', runId: 'run:1', payload: { inputTokens: 30, outputTokens: 5, usd: 0.3, calls: 2 } } });
    expect(state).toMatchObject({ tokensIn: 30, tokensOut: 5, costUsd: 0.3 });
  });
  it('leaves the fields out when the server sent no spend event', () => {
    const state = new ExecState();
    state.consume({ type: 'structured_event', event: { type: 'run.completed', runId: 'run:1', payload: {} } });
    const result = summarise(state, ok(['x']), 'done', 0, 10);
    expect(result).not.toHaveProperty('tokens_in');
    expect(result).not.toHaveProperty('cost_usd');
  });
});

// QA pass 3 X8: a run that the server cancelled printed its partial text as an ordinary error.
describe('a cancelled run (QA pass 3 X8)', () => {
  it('has its own subtype and exit code, and says it was cancelled before the partial text', () => {
    const state = new ExecState();
    state.consume({ type: 'text_delta', delta: 'Half an answer' });
    state.consume({ type: 'structured_event', event: { type: 'run.cancelled', runId: 'run:1', payload: {} } });
    const result = summarise(state, ok(['x']), 'done', 0, 10);
    expect(result).toMatchObject({ subtype: 'cancelled', exit_code: EXIT.cancelled, is_error: true });
    expect(result.result).toMatch(/^The run was cancelled/);
    expect(result.result).toMatch(/Half an answer/);
  });
  it('is not mistaken for a failure, and a failed run keeps the error subtype', () => {
    const failed = new ExecState();
    failed.consume({ type: 'structured_event', event: { type: 'run.failed', runId: 'run:1', payload: { error: 'boom' } } });
    expect(summarise(failed, ok(['x']), 'done', 0, 10)).toMatchObject({ subtype: 'error', exit_code: EXIT.failed });
  });
});

describe('skills the agent wrote (QA pass 3 X-08)', () => {
  const wroteSkill = { type: 'tool_start', toolCallId: 't1', tool: 'create_files', input: { files: [{ path: '.codoptic/skills/_pending/deploy/SKILL.md', content: 'x' }] } };

  it('says which skills wait for approval and that they are not loaded, and puts them in the JSON result', async () => {
    const h = harness((url) => (url.includes('/skills/pending') ? new Response(JSON.stringify({ skills: [{ name: 'deploy' }], problems: [] })) : sse([wroteSkill, structured('run.completed')])));
    const code = await runExec(ok(['--cwd', '/work/proj', 'write a deploy skill']), h.deps);
    expect(code).toBe(0);
    expect(h.err.join('')).toMatch(/1 skill the agent wrote waits for your approval and is not loaded: deploy/);
    expect(h.calls[1]!.url).toContain('/api/code-space/skills/pending?rootPath=%2Fwork%2Fproj');
    const json = harness((url) => (url.includes('/skills/pending') ? new Response(JSON.stringify({ skills: [{ name: 'deploy' }, { name: 'lint' }], problems: [] })) : sse([wroteSkill, structured('run.completed')])));
    await runExec(ok(['--output-format', 'json', 'write skills']), json.deps);
    expect(JSON.parse(json.out.join(''))).toMatchObject({ pending_skills: ['deploy', 'lint'] });
  });

  it('makes no extra request for a run that wrote no skill', async () => {
    const h = harness(() => sse([structured('run.completed')]));
    await runExec(ok(['say hi']), h.deps);
    expect(h.calls).toHaveLength(1);
    expect(h.err.join('')).toBe('');
  });
});

