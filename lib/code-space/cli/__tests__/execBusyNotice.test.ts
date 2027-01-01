// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseExecArgs, runExec, type ExecDeps } from '../exec';

// While the model refuses (HTTP 429, retries on the server), the stream can stay silent for minutes. One line on standard
// error says the model is busy; --json standard output carries only what the run writes as JSON.

function silentThenDone(silenceMs: number): typeof fetch {
  return (async (url: RequestInfo | URL) => {
    if (String(url).endsWith('/cancel')) return new Response('{}');
    const encoder = new TextEncoder();
    return new Response(new ReadableStream({
      async start(controller) {
        await new Promise((resolve) => setTimeout(resolve, silenceMs));
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'text_delta', delta: 'Hi' })}\n\n`));
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'structured_event', event: { type: 'run.completed', runId: 'run:1', payload: {} } })}\n\n`));
        controller.close();
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
}

function deps(fetchImpl: typeof fetch, out: string[], err: string[], extra: Partial<ExecDeps>): ExecDeps {
  return {
    fetch: fetchImpl,
    now: () => Date.now(),
    stdout: (text) => void out.push(text),
    stderr: (text) => void err.push(text),
    headers: () => ({}),
    creds: { providerId: 'freerouter', apiKey: '', model: 'test-model' },
    ...extra,
  };
}

const parsed = (args: string[]) => {
  const result = parseExecArgs(args, {}, '/work/project');
  if (!result.ok) throw new Error('parse failed');
  return result.options;
};

describe('waiting on a busy model is said', () => {
  it('prints one busy line on standard error after the silence, and the answer still comes on standard output', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runExec(parsed(['say hi']), deps(silentThenDone(120), out, err, { busyNoticeMs: 20, busyRepeatMs: 60_000 }));
    expect(code).toBe(0);
    expect(err.filter((line) => line.includes('The model is busy; trying again…'))).toHaveLength(1);
    expect(out.join('')).toBe('Hi\n');
  });

  it('says nothing when the server answers at once', async () => {
    const out: string[] = [];
    const err: string[] = [];
    await runExec(parsed(['say hi']), deps(silentThenDone(0), out, err, { busyNoticeMs: 50, busyRepeatMs: 60_000 }));
    expect(err.join('')).toBe('');
  });

  it('with --output-format json, standard output holds only the result, never the busy line', async () => {
    const out: string[] = [];
    const err: string[] = [];
    await runExec(parsed(['--output-format', 'json', 'say hi']), deps(silentThenDone(120), out, err, { busyNoticeMs: 20, busyRepeatMs: 60_000 }));
    expect(err.join('')).toContain('The model is busy');
    const lines = out.join('').trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({ is_error: false });
  });

  it('repeats no sooner than the repeat gap, so a long wait does not flood the terminal', async () => {
    const err: string[] = [];
    await runExec(parsed(['say hi']), deps(silentThenDone(180), [], err, { busyNoticeMs: 20, busyRepeatMs: 10_000 }));
    expect(err.filter((line) => line.includes('busy'))).toHaveLength(1);
  });
});
