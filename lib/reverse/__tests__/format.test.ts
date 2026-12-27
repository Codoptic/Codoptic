import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatJs } from '../format';
import { readPart } from '../trace';
import { recordFor, tempState, writeTree } from './fixtures';

let state: { dir: string; cleanup: () => void };
let work: string;

beforeEach(() => {
  state = tempState();
  work = mkdtempSync(path.join(os.tmpdir(), 'codoptic-format-'));
});

afterEach(() => {
  state.cleanup();
  rmSync(work, { recursive: true, force: true });
});

describe('minified JavaScript is read as lines', () => {
  it('pages a one-line bundle by formatted lines, and near finds the statement', () => {
    const folder = path.join(work, 'min');
    const filler = Array.from({ length: 3000 }, (_, i) => `var v${i}=${i}*2;`).join('');
    writeTree(folder, { 'dist/bundle.js': `${filler}function make(){const worktree={create:function(){return "Failed to create worktree"}};return worktree.create()}${filler}` });
    const part = readPart(recordFor(folder, 'folder'), { file: 'dist/bundle.js', near: 'worktree.create' });
    const lines = part.text.split('\n');
    expect(lines.length).toBeLessThanOrEqual(80);
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(200);
    expect(part.text).toContain('worktree.create');
    expect(part.text).toContain('Failed to create worktree');
    expect(part.fact.where).toMatch(/^dist\/bundle\.js:\d+$/);
  });

  it('cuts a long statement to 200 characters, and keeps the place it was found at', () => {
    const folder = path.join(work, 'long');
    const statement = `var pad="${'x'.repeat(300)} worktree.create ${'y'.repeat(300)}";`;
    writeTree(folder, { 'dist/long.js': `${statement}\n` });
    const part = readPart(recordFor(folder, 'folder'), { file: 'dist/long.js', near: 'worktree.create' });
    const widest = Math.max(...part.text.split('\n').map((line) => line.length));
    expect(widest).toBeLessThanOrEqual(200);
    expect(part.text).toContain('worktree.create');
  });

  it('formats a 2 MB one-line bundle in seconds', () => {
    const big = 'var a=1;'.repeat(250_000);
    const started = Date.now();
    const out = formatJs(big);
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(out.split('\n').length).toBeGreaterThan(1000);
  });

  it('keeps strings, template literals, regular expressions and comments whole', () => {
    const out = formatJs(String.raw`var s="a;b{c}";var t=` + '`x;${"}"}`' + String.raw`;var r=/[;{]\//g;// note; here` + '\nvar u=1;');
    expect(out).toContain('"a;b{c}"');
    expect(out).toContain('`x;${"}"}`');
    expect(out).toContain(String.raw`/[;{]\//g`);
    expect(out).toContain('// note; here');
  });

  it('masks a credential across the whole formatted text, so the section never shows it', () => {
    const folder = path.join(work, 'secret');
    const key = `AKIA${'ABCDEFGH23456789'}`;
    writeTree(folder, { 'app/main.js': `var a=1;var awsKey="${key}";var b=2;` });
    const part = readPart(recordFor(folder, 'folder'), { file: 'app/main.js', near: 'awsKey' });
    expect(part.text).toContain('awsKey');
    expect(part.text).not.toContain(key);
  });
});
