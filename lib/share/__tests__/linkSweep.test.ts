// @vitest-environment node
/**
 * V11 point 7: a link folder with no record, and a links.json.<digits>.tmp file, are removed on the first read after the server
 * starts, only when they are older than 10 minutes and only names this code makes. A symbolic link is never followed.
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ShareSnapshot } from '../snapshot';
import { createLink, linkFolder, sweepOrphanLinks } from '../store';

const DESIGN = 'a9'.repeat(8);
const ORPHAN = 'Q'.repeat(43);
const YOUNG = 'Y'.repeat(43);
let state: string;
let outside: string;
const root = () => path.join(state, 'share');
const old = (file: string) => {
  const then = new Date(Date.now() - 20 * 60 * 1000);
  utimesSync(file, then, then);
};

const snap: ShareSnapshot = { format: 1, title: 'Plan', revision: 1, createdAt: 0, css: '', boards: [], states: [] };

beforeEach(() => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-sweep-'));
  outside = mkdtempSync(path.join(os.tmpdir(), 'codoptic-outside-'));
  process.env.CODOPTIC_STATE_DIR = state;
  mkdirSync(path.join(state, 'designs', DESIGN), { recursive: true });
  writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), '{}');
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(state, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe('the first read sweeps what a crash left behind', () => {
  it('removes an old folder with no record and an old links.json temp file, and keeps the rest', () => {
    const { record } = createLink({ designId: DESIGN, snapshot: snap, expiry: 'never' });
    // An old folder with no record (a kill between the copy and links.json).
    mkdirSync(path.join(root(), ORPHAN));
    writeFileSync(path.join(root(), ORPHAN, 'snapshot.json'), '{}');
    old(path.join(root(), ORPHAN, 'snapshot.json'));
    old(path.join(root(), ORPHAN));
    // A young folder with no record: it may still be being written.
    mkdirSync(path.join(root(), YOUNG));
    // An old temp file and a young one, with the name this code makes.
    writeFileSync(path.join(root(), 'links.json.4242.tmp'), '{"key":"x"}');
    old(path.join(root(), 'links.json.4242.tmp'));
    writeFileSync(path.join(root(), 'links.json.4243.tmp'), '{}');
    // A file nobody made, old, and a temp name of another shape.
    writeFileSync(path.join(root(), 'notes.txt'), 'keep me');
    old(path.join(root(), 'notes.txt'));
    writeFileSync(path.join(root(), 'links.json.abc.tmp'), 'x');
    old(path.join(root(), 'links.json.abc.tmp'));
    // The folder of a link with a record, old too: it stays.
    old(linkFolder(record.id));

    const removed = sweepOrphanLinks();
    expect(removed).toBe(2);
    expect(existsSync(path.join(root(), ORPHAN))).toBe(false);
    expect(existsSync(path.join(root(), 'links.json.4242.tmp'))).toBe(false);
    expect(existsSync(path.join(root(), YOUNG))).toBe(true);
    expect(existsSync(path.join(root(), 'links.json.4243.tmp'))).toBe(true);
    expect(existsSync(path.join(root(), 'notes.txt'))).toBe(true);
    expect(existsSync(path.join(root(), 'links.json.abc.tmp'))).toBe(true);
    expect(existsSync(linkFolder(record.id))).toBe(true);
    expect(JSON.parse(readFileSync(path.join(root(), 'links.json'), 'utf8'))[record.id]).toBeDefined();
  });

  it('removes no folder when the list of links cannot be read or is gone: every folder would look like one with no record', () => {
    const { record } = createLink({ designId: DESIGN, snapshot: snap, expiry: 'never' });
    old(linkFolder(record.id));
    writeFileSync(path.join(root(), 'links.json'), '{"half');
    expect(sweepOrphanLinks()).toBe(0);
    expect(existsSync(linkFolder(record.id))).toBe(true);
    rmSync(path.join(root(), 'links.json'));
    expect(sweepOrphanLinks()).toBe(0);
    expect(existsSync(linkFolder(record.id))).toBe(true);
  });

  it('keeps a damaged list beside the new one when a link is made, so the old links can be put back', () => {
    createLink({ designId: DESIGN, snapshot: snap, expiry: 'never' });
    writeFileSync(path.join(root(), 'links.json'), '{"half');
    const { record } = createLink({ designId: DESIGN, snapshot: snap, expiry: 'never' });
    expect(Object.keys(JSON.parse(readFileSync(path.join(root(), 'links.json'), 'utf8')))).toEqual([record.id]);
    const kept = readdirSync(root()).filter((name) => name.startsWith('links.json.damaged-'));
    expect(kept).toHaveLength(1);
    expect(readFileSync(path.join(root(), kept[0]!), 'utf8')).toBe('{"half');
  });

  it('never follows a symbolic link: the folder it points to is left as it is', () => {
    const target = path.join(outside, 'keep');
    mkdirSync(target);
    writeFileSync(path.join(target, 'file.txt'), 'keep me');
    mkdirSync(root(), { recursive: true });
    symlinkSync(target, path.join(root(), ORPHAN));
    old(path.join(root(), ORPHAN));
    sweepOrphanLinks();
    expect(lstatSync(path.join(root(), ORPHAN), { throwIfNoEntry: false })?.isSymbolicLink()).toBe(true);
    expect(readFileSync(path.join(target, 'file.txt'), 'utf8')).toBe('keep me');
  });
});
