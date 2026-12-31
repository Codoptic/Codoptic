import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveMediaSettings } from '@/lib/media/settings';
import { imageTools } from '../tools/image';
import type { ToolContext } from '../tool';

const JPEG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
let stateDir: string;
let folder: string;
const saved: Record<string, string | undefined> = {};

beforeEach(async () => {
  for (const k of ['CODOPTIC_STATE_DIR', 'OPENAI_API_KEY']) saved[k] = process.env[k];
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'tic-img-state-'));
  folder = await mkdtemp(path.join(os.tmpdir(), 'tic-img-folder-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  delete process.env.OPENAI_API_KEY;
});

afterEach(async () => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  vi.unstubAllGlobals();
  await rm(stateDir, { recursive: true, force: true });
  await rm(folder, { recursive: true, force: true });
});

const tool = (fetchFn?: typeof fetch) => imageTools({ folder, fetch: fetchFn })[0]!;
const ctx = (extra: Partial<ToolContext> = {}): ToolContext => ({ ticId: 't1', via: 'chat', ...extra }) as ToolContext;

describe('Tic picture tool', () => {
  it('refuses a private chat when no local picture runner is set, and sends nothing', async () => {
    const fetchMock = vi.fn(async (..._args: unknown[]) => new Response('{}', { status: 200 }));
    process.env.OPENAI_API_KEY = 'test-openai-key';
    const outcome = await tool(fetchMock as unknown as typeof fetch).run({ prompt: 'a fox' }, ctx({ private: true }));
    expect(outcome.failed).toBe(true);
    expect(outcome.text).toContain('In a private chat Tic only makes pictures on this Mac');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('in a private chat uses only the local runner, and saves the picture in Tic\'s folder', async () => {
    await saveMediaSettings({ localEndpoint: 'http://127.0.0.1:8190' });
    process.env.OPENAI_API_KEY = 'test-openai-key';
    const fetchMock = vi.fn(async (..._args: unknown[]) => new Response(JSON.stringify({ data: [{ b64_json: JPEG.toString('base64') }] }), { status: 200, headers: { 'content-type': 'application/json' } }));
    const outcome = await tool(fetchMock as unknown as typeof fetch).run({ prompt: 'a fox' }, ctx({ private: true }));
    expect(outcome.failed).toBeUndefined();
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls).toEqual(['http://127.0.0.1:8190/v1/images/generations']);
    expect(urls.some((u) => u.includes('openai.com'))).toBe(false);
    const saved = outcome.text.match(/images\/[^\s,]+\.jpg/)?.[0];
    expect(saved).toBeTruthy();
    expect(await readFile(path.join(folder, saved!))).toEqual(JPEG);
    expect(outcome.private).toBe(true);
    // The picture is also a file the tool returns, so the chat shows it and a channel can take it.
    expect(outcome.files).toEqual([{ path: saved, mime: 'image/jpeg', name: path.basename(saved!), size: JPEG.length, job: expect.stringMatching(/^img_/) }]);
  });

  it('a picture made in a private chat is marked private, so reading it back keeps the chat private', async () => {
    const { madeFileMark } = await import('../store');
    await saveMediaSettings({ localEndpoint: 'http://127.0.0.1:8190' });
    process.env.OPENAI_API_KEY = 'test-openai-key';
    const fetchMock = vi.fn(async (..._args: unknown[]) => new Response(JSON.stringify({ data: [{ b64_json: JPEG.toString('base64') }] }), { status: 200, headers: { 'content-type': 'application/json' } }));
    const outcome = await tool(fetchMock as unknown as typeof fetch).run({ prompt: 'a fox' }, ctx({ private: true }));
    const rel = outcome.files![0]!.path;
    expect(await madeFileMark('t1', path.join(folder, rel))).toEqual({ private: true, outside: true });
  });

  it('asks for a paid picture with the model and an unknown cost shown', async () => {
    process.env.OPENAI_API_KEY = 'test-openai-key';
    const action = await tool().assess!({ prompt: 'a fox', count: 2 });
    expect(action.kind).toBe('reach');
    expect(action.preview).toContain('OpenAI image model');
    expect(action.preview).toContain('The price is not confirmed');
  });

  it('refuses a sexual picture of a named real person before anything runs', async () => {
    const fetchMock = vi.fn(async (..._args: unknown[]) => new Response('{}'));
    const outcome = await tool(fetchMock as unknown as typeof fetch).run({ prompt: 'nude photo of Jane Smith' }, ctx());
    expect(outcome.failed).toBe(true);
    expect(outcome.text).toContain('Codoptic will not make sexual pictures of a real, named person.');
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(stat(path.join(folder, 'images'))).rejects.toThrow();
  });
});
