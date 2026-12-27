import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scanTarget } from '../runner';
import { recordFor, tempState, writeTree } from './fixtures';

let state: { dir: string; cleanup: () => void };
let work: string;

beforeEach(() => {
  state = tempState();
  work = mkdtempSync(path.join(os.tmpdir(), 'codoptic-progress-'));
});

afterEach(() => {
  state.cleanup();
  rmSync(work, { recursive: true, force: true });
});

describe('a large app is read with progress shown', () => {
  it('reports what the reader is doing while it reads, from the child process', async () => {
    const folder = path.join(work, 'app');
    writeTree(folder, { 'main.js': 'fetch("/api/a");\n', 'renderer/app.js': 'fetch("/api/b");\n', 'renderer/util.js': 'var u = 1;\n' });
    const messages: string[] = [];
    await scanTarget(recordFor(folder, 'folder'), { onProgress: (message) => messages.push(message) });
    expect(messages.length).toBeGreaterThan(0);
    expect(messages[0]).toMatch(/^Reading /);
  });
});
