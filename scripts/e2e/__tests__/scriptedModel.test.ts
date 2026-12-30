// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { startScriptedModel, type ScriptedModel } from '../scripted-model.mjs';

// A stand-in for the model endpoint of the browser checks. Each chat request takes the next scripted answer, in order, so a
// check can say exactly what the model says, when it waits, and when it is refused for a limit.

let model: ScriptedModel | null = null;
afterEach(async () => {
  await model?.close();
  model = null;
});

const chat = (url: string, body: Record<string, unknown>) =>
  fetch(`${url}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'fr-code', messages: [{ role: 'user', content: 'go' }], ...body }) });

/** The data lines of a streamed answer, parsed. */
async function frames(res: Response): Promise<Array<Record<string, any>>> {
  const text = await res.text();
  return text.split('\n').filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]').map((line) => JSON.parse(line.slice(6)) as Record<string, any>);
}

describe('scripted model', () => {
  it('streams a scripted text answer in OpenAI chunks, then ends with DONE', async () => {
    model = await startScriptedModel({ port: 0, steps: [{ text: 'Split into two files.' }] });
    const res = await chat(model.url, { stream: true });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const text = await res.clone().text();
    expect(text.endsWith('data: [DONE]\n\n')).toBe(true);
    const parts = await frames(res);
    const content = parts.map((part) => part.choices[0].delta.content ?? '').join('');
    expect(content).toBe('Split into two files.');
    expect(parts.at(-1)!.choices[0].finish_reason).toBe('stop');
  });

  it('answers a scripted tool call with its name and arguments, and finishes with tool_calls', async () => {
    model = await startScriptedModel({ port: 0, steps: [{ tool: 'write_file', args: { path: 'a.txt', content: 'hi' } }] });
    const parts = await frames(await chat(model.url, { stream: true }));
    const calls = parts.flatMap((part) => part.choices[0].delta.tool_calls ?? []);
    expect(calls[0].function.name).toBe('write_file');
    expect(JSON.parse(calls.map((call: { function: { arguments: string } }) => call.function.arguments).join(''))).toEqual({ path: 'a.txt', content: 'hi' });
    expect(parts.at(-1)!.choices[0].finish_reason).toBe('tool_calls');
  });

  it('answers 429 with a Retry-After wait when the step says so, and then the next step', async () => {
    model = await startScriptedModel({ port: 0, steps: [{ status: 429, retryAfter: 3 }, { text: 'after the wait' }] });
    const first = await chat(model.url, {});
    expect(first.status).toBe(429);
    expect(first.headers.get('retry-after')).toBe('3');
    const second = await chat(model.url, {});
    expect(second.status).toBe(200);
    expect((await second.json()).choices[0].message.content).toBe('after the wait');
  });

  it('holds a paused answer until it is released, and reports how many requests waited', async () => {
    model = await startScriptedModel({ port: 0, steps: [{ pause: true, text: 'released' }] });
    const pending = chat(model.url, {}).then((res) => res.json());
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect((await (await fetch(`${model.url}/__status`)).json()).paused).toBe(1);
    await fetch(`${model.url}/__release`, { method: 'POST' });
    expect((await pending).choices[0].message.content).toBe('released');
  });

  it('answers a request with no step left, so a run never hangs, and counts it as missed', async () => {
    model = await startScriptedModel({ port: 0, steps: [] });
    const body = await (await chat(model.url, {})).json();
    expect(body.choices[0].message.content).toContain('no scripted answer left');
    expect((await (await fetch(`${model.url}/__status`)).json()).missed).toBe(1);
  });

  it('a step with match is taken only by a request whose messages contain that text, so parallel steps keep their own answers', async () => {
    model = await startScriptedModel({ port: 0, steps: [{ match: 'beta', text: 'for beta' }, { match: 'alpha', text: 'for alpha' }] });
    const alpha = await (await chat(model.url, { messages: [{ role: 'user', content: 'alpha task' }] })).json();
    expect(alpha.choices[0].message.content).toBe('for alpha');
    const beta = await (await chat(model.url, { messages: [{ role: 'user', content: 'beta task' }] })).json();
    expect(beta.choices[0].message.content).toBe('for beta');
  });

  it('a match list takes a request only when every text in it is there', async () => {
    model = await startScriptedModel({ port: 0, steps: [{ match: ['helper', 'alpha'], text: 'helper alpha' }, { match: 'alpha', text: 'plain alpha' }] });
    const plain = await (await chat(model.url, { messages: [{ role: 'user', content: 'alpha only' }] })).json();
    expect(plain.choices[0].message.content).toBe('plain alpha');
    const helper = await (await chat(model.url, { messages: [{ role: 'system', content: 'helper' }, { role: 'user', content: 'alpha' }] })).json();
    expect(helper.choices[0].message.content).toBe('helper alpha');
  });

  it('with a dump file, writes each request as one JSON line, so a failing check can be read back', async () => {
    const { mkdtempSync, readFileSync } = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dump = path.join(mkdtempSync(path.join(os.tmpdir(), 'scripted-dump-')), 'requests.jsonl');
    model = await startScriptedModel({ port: 0, steps: [{ text: 'logged' }], dump });
    await chat(model.url, { messages: [{ role: 'user', content: 'first' }, { role: 'tool', content: 'Cannot complete yet.' }] });
    const line = JSON.parse(readFileSync(dump, 'utf8').trim().split('\n')[0]!);
    expect(line.messages.at(-1)).toMatchObject({ role: 'tool', content: 'Cannot complete yet.' });
  });

  it('takes more steps while it runs, lists models, and keeps a log of each request', async () => {
    model = await startScriptedModel({ port: 0, steps: [] });
    await fetch(`${model.url}/__queue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify([{ text: 'added later' }]) });
    expect((await (await chat(model.url, {})).json()).choices[0].message.content).toBe('added later');
    const models = await (await fetch(`${model.url}/v1/models`)).json();
    expect(models.data[0].id).toBe('fr-code');
    const status = await (await fetch(`${model.url}/__status`)).json();
    expect(status).toMatchObject({ served: 1, queued: 0, requests: [{ lastUser: 'go' }] });
  });
});
