import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readPersonMessages, recordPersonMessages, summaryPersonMessages } from '../personMessageLog';

// The person's own messages are not lost in the middle of a long conversation: each one is kept in full, once, in a file the
// agent can read, and the summary holds the newest in full with a pointer to the rest.

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-person-log-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', path.join(root, 'state'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

const request = (i: number) => `Request ${i}: ${'please check the thing carefully. '.repeat(12)}end ${i}.`;

describe('the person messages across compactions', () => {
  it('keeps every message once, even when earlier compactions dropped them from the thread', async () => {
    const all = Array.from({ length: 39 }, (_, i) => request(i));
    // Three compactions: each keeps only the latest part of the conversation the thread still holds.
    await recordPersonMessages('s-log', all.slice(0, 20));
    await recordPersonMessages('s-log', all.slice(8, 30));
    await recordPersonMessages('s-log', all.slice(20));
    const kept = await readPersonMessages('s-log');
    expect(kept).toHaveLength(39);
    expect(kept).toEqual(all);
    // Nothing is left in the project until the agent needs to read it there.
    expect(await readdir(root)).toEqual(['state']);
    await summaryPersonMessages(root, 's-log', 1_000);
    expect(await readFile(path.join(root, '.agent', 'person-messages', '.gitignore'), 'utf8')).toBe('*\n');
    const text = await readFile(path.join(root, '.agent', 'person-messages', (await import('../personMessageLog')).personMessageFileName('s-log')), 'utf8');
    for (let i = 0; i < 39; i += 1) expect(text.split(`Request ${i}:`).length - 1).toBe(1);
  });

  it('gives the summary the newest messages in full, and points to the file for the older ones', async () => {
    const all = Array.from({ length: 39 }, (_, i) => request(i));
    await recordPersonMessages('s-sum', all);
    const { summary, file } = await summaryPersonMessages(root, 's-sum', 6_000);
    expect(summary.at(-1)).toBe(all[38]);
    expect(summary.join('\n')).toContain(file);
    expect(summary.join('\n')).toMatch(/\d+ earlier message/);
    expect(summary.join('\n')).not.toContain(all[0]!);
  });
});
