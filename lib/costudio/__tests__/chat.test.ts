import os from 'node:os';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  appendChatLine,
  chatState,
  endLive,
  historyMessages,
  liveOf,
  noteTool,
  onChatChange,
  publishChat,
  readChat,
  recordTurn,
  startLive,
  stopLive,
  CHAT_LINES_KEPT,
  HISTORY_CHARS,
  type ChatLine,
} from '../chat';
import { createProject, restoreFromTrash, trashProject } from '../store';

const SCRATCH = path.join(os.tmpdir(), 'costudio-tests');
let dir = '';

beforeAll(async () => {
  await fs.mkdir(SCRATCH, { recursive: true });
  dir = await fs.mkdtemp(path.join(SCRATCH, 'chat-'));
  process.env.CODOPTIC_STATE_DIR = dir;
});
afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

async function newFilm(): Promise<string> {
  return (await createProject({ idea: 'A bakery opens on Main Street at dawn.' })).id;
}

const filmFolder = (id: string) => path.join(dir, 'costudio', 'projects', id);

describe('the film chat on disk', () => {
  it('keeps each line in the film folder, with who, text, time and how the turn ended', async () => {
    const id = await newFilm();
    await appendChatLine(id, { who: 'person', text: 'Make it calmer' });
    await appendChatLine(id, { who: 'agent', text: 'Done.', tools: [{ name: 'change_film', ok: true, summary: 'Changed shot 1' }], end: 'done' });
    const lines = await readChat(id);
    expect(lines.map((l) => [l.who, l.text])).toEqual([['person', 'Make it calmer'], ['agent', 'Done.']]);
    expect(lines[1]).toMatchObject({ end: 'done', tools: [{ name: 'change_film', ok: true, summary: 'Changed shot 1' }] });
    expect(typeof lines[0]!.at).toBe('number');
    expect(typeof lines[0]!.id).toBe('string');
    await expect(fs.stat(path.join(filmFolder(id), 'chat.json'))).resolves.toBeDefined();
  });

  it('keeps only the newest lines', async () => {
    const id = await newFilm();
    for (let i = 0; i < CHAT_LINES_KEPT + 5; i++) await appendChatLine(id, { who: 'person', text: `line ${i}` });
    const lines = await readChat(id);
    expect(lines).toHaveLength(CHAT_LINES_KEPT);
    expect(lines[lines.length - 1]!.text).toBe(`line ${CHAT_LINES_KEPT + 4}`);
  });

  it('writes the file private and leaves no temporary file beside it', async () => {
    const id = await newFilm();
    await appendChatLine(id, { who: 'person', text: 'Hello' });
    const stat = await fs.stat(path.join(filmFolder(id), 'chat.json'));
    expect(stat.mode & 0o777).toBe(0o600);
    const names = await fs.readdir(filmFolder(id));
    expect(names.filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('goes to the trash with the film and comes back with it', async () => {
    const id = await newFilm();
    await appendChatLine(id, { who: 'person', text: 'Keep me' });
    await trashProject(id);
    expect(await readChat(id)).toEqual([]);
    await restoreFromTrash(id);
    expect((await readChat(id)).map((l) => l.text)).toEqual(['Keep me']);
  });

  it('does not write for a film that is gone, and does not bring its folder back', async () => {
    const id = await newFilm();
    await trashProject(id);
    expect(await appendChatLine(id, { who: 'person', text: 'Too late' })).toBeNull();
    await expect(fs.stat(filmFolder(id))).rejects.toThrow();
  });

  it('reads nothing for an id that is not a film id', async () => {
    expect(await readChat('../../etc')).toEqual([]);
  });
});

describe('the history the agent is given', () => {
  const line = (who: ChatLine['who'], text: string, n: number): ChatLine => ({ id: `${n}`, who, text, at: n });

  it('gives the last six lines as real messages, person as user and agent as assistant', () => {
    const lines = Array.from({ length: 8 }, (_, i) => line(i % 2 ? 'agent' : 'person', `m${i}`, i));
    const messages = historyMessages(lines);
    expect(messages.map((m) => m.content)).toEqual(['m2', 'm3', 'm4', 'm5', 'm6', 'm7']);
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
  });

  it('cuts each text to 1,500 characters and leaves out lines with no text', () => {
    const long = 'x'.repeat(HISTORY_CHARS + 300);
    const messages = historyMessages([line('person', '', 1), line('agent', long, 2)]);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.content).toHaveLength(HISTORY_CHARS);
  });

  it('carries no tool lines into the history', () => {
    const messages = historyMessages([{ id: '1', who: 'agent', text: 'Done.', at: 1, tools: [{ name: 'x', ok: true, summary: 'Changed' }], end: 'done' }]);
    expect(messages).toEqual([{ role: 'assistant', content: 'Done.' }]);
  });
});

describe('the live turn', () => {
  it('reports a running turn with its latest tool line, and Stop aborts it', async () => {
    const id = await newFilm();
    const abort = new AbortController();
    startLive(id, abort);
    noteTool(id, { name: 'a', ok: true, summary: 'Read the film' });
    noteTool(id, { name: 'b', ok: true, summary: 'Changed shot 2' });
    expect(liveOf(id)).toEqual({ latest: 'Changed shot 2' });
    expect(await chatState(id)).toMatchObject({ running: true, latest: 'Changed shot 2' });
    expect(stopLive(id)).toBe(true);
    expect(abort.signal.aborted).toBe(true);
    endLive(id);
    expect(await chatState(id)).toMatchObject({ running: false, latest: null });
    expect(stopLive(id)).toBe(false);
  });

  it('tells listeners when the chat changes', () => {
    const id = '0123456789abcdef';
    const seen: number[] = [];
    const stop = onChatChange(id, () => seen.push(1));
    publishChat(id);
    stop();
    publishChat(id);
    expect(seen).toEqual([1]);
  });
});

describe('recording a turn', () => {
  it('saves the person line at the start, before any answer', async () => {
    const id = await newFilm();
    const rec = await recordTurn(id, 'Make the first shot calmer', new AbortController());
    expect((await readChat(id)).map((l) => [l.who, l.text])).toEqual([['person', 'Make the first shot calmer']]);
    expect(rec.history).toEqual([]);
    rec.observe({ type: 'done', reason: 'answered', text: '' });
    await rec.finish();
  });

  it('saves the answer with its tool lines when the turn ends', async () => {
    const id = await newFilm();
    const rec = await recordTurn(id, 'Shorter please', new AbortController());
    rec.observe({ type: 'tool', name: 'change_film', ok: true, summary: 'Shortened shot 3' });
    expect(liveOf(id)?.latest).toBe('Shortened shot 3');
    rec.observe({ type: 'done', reason: 'answered', text: 'Shot 3 is shorter.' });
    await rec.finish();
    const last = (await readChat(id)).at(-1)!;
    expect(last).toMatchObject({ who: 'agent', text: 'Shot 3 is shorter.', end: 'done', tools: [{ name: 'change_film', ok: true, summary: 'Shortened shot 3' }] });
    expect(liveOf(id)).toBeNull();
  });

  it('saves a stopped answer as stopped', async () => {
    const id = await newFilm();
    const rec = await recordTurn(id, 'Longer', new AbortController());
    rec.observe({ type: 'done', reason: 'stopped', text: 'Let me' });
    await rec.finish();
    expect((await readChat(id)).at(-1)).toMatchObject({ who: 'agent', text: 'Let me', end: 'stopped' });
  });

  it('saves a failed answer as an error, with its words', async () => {
    const id = await newFilm();
    const rec = await recordTurn(id, 'Add a title', new AbortController());
    rec.observe({ type: 'error', message: 'The connection dropped.' });
    await rec.finish();
    expect((await readChat(id)).at(-1)).toMatchObject({ who: 'agent', text: 'The connection dropped.', end: 'error' });
  });

  it('saves an error when the turn ends without an answer', async () => {
    const id = await newFilm();
    const rec = await recordTurn(id, 'Add a title', new AbortController());
    await rec.finish();
    expect((await readChat(id)).at(-1)).toMatchObject({ who: 'agent', end: 'error' });
  });

  it('gives the next turn the earlier lines as history', async () => {
    const id = await newFilm();
    const first = await recordTurn(id, 'Make it a calm film', new AbortController());
    first.observe({ type: 'done', reason: 'answered', text: 'It is calmer now.' });
    await first.finish();
    const second = await recordTurn(id, 'Make it a bit calmer than that', new AbortController());
    expect(second.history.map((m) => [m.role, m.content])).toEqual([['user', 'Make it a calm film'], ['assistant', 'It is calmer now.']]);
    second.observe({ type: 'done', reason: 'answered', text: '' });
    await second.finish();
  });
});
