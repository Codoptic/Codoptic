// @vitest-environment node
/**
 * V11 attack, part 5: keys, Stop, the comment race, trash, restart and the clock. Gateway 3421, fake app 3422, temporary state folder.
 */
import http from 'node:http';
import net from 'node:net';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGateway } from '@/lib/remote/gateway';
import { appendComment, createLink, endAllLinks, endLink, endLinksForDesign, linkFolder, listLinks, openLink, readComments } from '@/lib/share/store';
import type { ShareSnapshot } from '@/lib/share/snapshot';

const HOST = 'share.example.test';
const GATE = 3421;
const APP = 3422;
const DESIGN = '1'.repeat(16);
let state: string;
let app: http.Server;
let gateway: http.Server;
const log: string[] = [];
const captured: string[] = [];
const realError = console.error;

const snap = (html = 'hi'): ShareSnapshot => ({ format: 1, title: 'Plan', revision: 1, createdAt: 0, css: '', states: [], boards: [{ id: 'b1', name: 'One', kind: 'screen', w: 100, h: 100, html, play: {} }] });
const designPath = () => path.join(state, 'designs', DESIGN, 'design.json');

beforeAll(async () => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-attack-keys-'));
  process.env.CODOPTIC_STATE_DIR = state;
  mkdirSync(path.join(state, 'designs', DESIGN), { recursive: true });
  writeFileSync(designPath(), '{}');
  app = http.createServer((_req, res) => res.end('app'));
  await new Promise<void>((resolve) => app.listen(APP, '127.0.0.1', () => resolve()));
  gateway = createGateway({ site: () => ({ origin: `https://${HOST}`, host: HOST }), app: () => `http://127.0.0.1:${APP}` });
  await new Promise<void>((resolve) => gateway.listen(GATE, '127.0.0.1', () => resolve()));
  console.error = (...args: unknown[]) => {
    captured.push(args.map(String).join(' '));
    realError(...args);
  };
});

afterAll(() => {
  console.error = realError;
  gateway.close();
  app.close();
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(state, { recursive: true, force: true });
  writeFileSync(path.join(import.meta.dirname, 'keys.results.txt'), log.join('\n') + '\n');
});

describe('V11-9 Stop while a copy is being read', () => {
  for (let run = 1; run <= 3; run++) {
    it(`run ${run}: Stop in the middle of a 20 MB copy; how many bytes arrive after Stop?`, async () => {
      const { record, key } = createLink({ designId: DESIGN, snapshot: snap('y'.repeat(20 * 1024 * 1024)), expiry: 'never', now: Date.now() });
      let total = 0;
      let afterStop = 0;
      let stoppedAt = -1;
      let stopTime = 0;
      const closedAt = await new Promise<number>((resolve) => {
        const s = net.connect(GATE, '127.0.0.1');
        s.on('error', () => undefined);
        s.on('close', () => resolve(Date.now()));
        s.on('data', (d) => {
          total += d.length;
          if (stoppedAt >= 0) afterStop += d.length;
          if (stoppedAt < 0 && total > 1024 * 1024) {
            stoppedAt = total;
            stopTime = Date.now();
            endLink(record.id);
          }
        });
        s.write(`GET /d/${record.id}/data HTTP/1.1\r\nHost: ${HOST}\r\nx-forwarded-host: ${HOST}\r\nx-share-key: ${key}\r\nOrigin: null\r\nConnection: close\r\n\r\n`);
        setTimeout(() => resolve(Date.now()), 15_000);
      });
      log.push(`stop in flight run ${run}: stopped after ${stoppedAt} bytes; bytes received after Stop ${afterStop}; total ${total} of about ${20 * 1024 * 1024}; socket closed ${closedAt - stopTime} ms after Stop`);
      expect(stoppedAt).toBeGreaterThan(0);
    }, 30_000);
  }
});

describe('V11-9 a comment still arriving when Stop is pressed', () => {
  for (let run = 1; run <= 3; run++) {
    it(`run ${run}: the body arrives after Stop. Is the comment kept, and does the folder come back?`, async () => {
      const { record, key } = createLink({ designId: DESIGN, snapshot: snap(), expiry: 'never', now: Date.now() });
      const body = JSON.stringify({ text: `late comment ${run}` });
      const status = await new Promise<string>((resolve) => {
        const s = net.connect(GATE, '127.0.0.1');
        let head = '';
        s.on('data', (d) => (head += d.toString('latin1')));
        s.on('error', () => undefined);
        s.on('close', () => resolve(head.split('\r\n')[0] ?? 'no reply'));
        s.write(`POST /d/${record.id}/comments HTTP/1.1\r\nHost: ${HOST}\r\nx-forwarded-host: ${HOST}\r\nx-share-key: ${key}\r\nOrigin: null\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body.slice(0, 5)}`);
        setTimeout(() => {
          endLink(record.id);
          s.write(body.slice(5));
        }, 300);
        setTimeout(() => s.destroy(), 3000);
      });
      const folderBack = existsSync(linkFolder(record.id));
      const file = path.join(linkFolder(record.id), 'comments.jsonl');
      const kept = folderBack && existsSync(file) ? readFileSync(file, 'utf8').includes(`late comment ${run}`) : false;
      log.push(`comment after Stop run ${run}: reply ${status}; folder back ${folderBack}; comment kept on disk ${kept}`);
      expect(status.length).toBeGreaterThan(0);
    }, 20_000);
  }
});

describe('V11-9 Trash during Create (ordering, run in the store)', () => {
  for (let run = 1; run <= 3; run++) {
    it(`run ${run}: the trash hook runs, then Create finishes; then the design is restored`, () => {
      // shareDesign awaits the design read before it writes the link. Trash's hook (endLinksForDesign) can run in that gap.
      endLinksForDesign(DESIGN);
      const { record, key } = createLink({ designId: DESIGN, snapshot: snap(), expiry: 'never', now: Date.now() });
      const openAfterTrash = listLinks(DESIGN).find((l) => l.id === record.id)?.endedAt === null;
      renameSync(designPath(), designPath() + '.trashed');
      const whileTrashed = openLink(record.id, key);
      renameSync(designPath() + '.trashed', designPath());
      const afterRestore = openLink(record.id, key);
      log.push(`trash during create run ${run}: link open in the list after trash hook ${openAfterTrash}; served while trashed ${whileTrashed !== null}; served after restore ${afterRestore !== null}`);
      endLink(record.id);
      expect(openAfterTrash).toBe(true);
    });
  }
});

describe('V11-3 keys: one answer, no key in logs, errors or pages', () => {
  it('a wrong id, a wrong key and an ended link look the same, and the key never reaches a log or a body', async () => {
    const live = createLink({ designId: DESIGN, snapshot: snap(), expiry: 'never', now: Date.now() });
    const get = (p: string, key: string) =>
      new Promise<{ status: number; body: string }>((resolve) => {
        const req = http.get({ host: '127.0.0.1', port: GATE, path: p, agent: false, headers: { 'x-forwarded-host': HOST, 'x-share-key': key, origin: 'null' } }, (res) => {
          let b = '';
          res.on('data', (c) => (b += c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b }));
        });
        req.on('error', () => resolve({ status: 0, body: '' }));
      });
    captured.length = 0;
    const answers = [
      await get(`/d/${live.record.id}/data`, 'A'.repeat(43)),
      await get(`/d/${'B'.repeat(43)}/data`, live.key),
      await get(`/d/${live.record.id}/data`, 'short'),
      await get(`/d/${live.record.id}/data?key=${live.key}`, ''),
    ];
    const page = await new Promise<string>((resolve) => http.get({ host: '127.0.0.1', port: GATE, path: `/d/${live.record.id}`, agent: false, headers: { 'x-forwarded-host': HOST } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve(b)); }));
    const bodiesAgree = answers.slice(0, 3).every((a) => a.status === answers[0]!.status && a.body === answers[0]!.body);
    const keyInBodies = answers.some((a) => a.body.includes(live.key)) || page.includes(live.key);
    const keyInLogs = captured.some((line) => line.includes(live.key));
    log.push(`answers: ${answers.map((a) => a.status).join(', ')}; identical for wrong id, wrong key, short key: ${bodiesAgree}; key in any body or page ${keyInBodies}; key in any logged error ${keyInLogs}`);
    expect(bodiesAgree).toBe(true);
    endLink(live.record.id);
  });
});

describe('V11-3 the clock and restart', () => {
  it('a link ends at its time; with the Mac clock set back, the ended-by-time link serves again (local clock is the limit)', () => {
    const made = createLink({ designId: DESIGN, snapshot: snap(), expiry: '7d', now: 1_000_000 });
    const day = 24 * 60 * 60 * 1000;
    const atEnd = openLink(made.record.id, made.key, 1_000_000 + 8 * day);
    const setBack = openLink(made.record.id, made.key, 1_000_000 + 1 * day);
    log.push(`clock: 7-day link at day 8 served ${atEnd !== null}; with the clock set back to day 1 served ${setBack !== null}`);
    expect(atEnd).toBeNull();
    endLink(made.record.id);
  });

  it('a stopped link stays stopped after a restart (the records are read again from disk)', () => {
    const made = createLink({ designId: DESIGN, snapshot: snap(), expiry: 'never', now: Date.now() });
    endLink(made.record.id);
    // A restart re-reads links.json; the store keeps no memory of endings outside the file.
    const again = openLink(made.record.id, made.key);
    log.push(`restart: stopped link served after a re-read: ${again !== null}`);
    expect(again).toBeNull();
  });

  it('a torn comment line (app killed mid-write) is skipped, and the good ones are kept', () => {
    const made = createLink({ designId: DESIGN, snapshot: snap(), expiry: 'never', now: Date.now() });
    appendComment(made.record.id, { id: 'a'.repeat(16), text: 'good one', name: 'V', at: 1 });
    writeFileSync(path.join(linkFolder(made.record.id), 'comments.jsonl'), readFileSync(path.join(linkFolder(made.record.id), 'comments.jsonl'), 'utf8') + '{"id":"bbbb","te');
    const seen = readComments(made.record.id).map((c) => c.text);
    log.push(`torn line: comments read back ${JSON.stringify(seen)}`);
    expect(seen).toEqual(['good one']);
    endAllLinks();
  });
});

describe('V11-3 keys: timing of a missing id against a wrong key (measurement)', () => {
  it('median time of 300 lookups each', () => {
    const live = createLink({ designId: DESIGN, snapshot: snap(), expiry: 'never', now: Date.now() });
    const time = (id: string, key: string) => {
      const t0 = process.hrtime.bigint();
      openLink(id, key);
      return Number(process.hrtime.bigint() - t0) / 1e3;
    };
    const missing: number[] = [];
    const wrong: number[] = [];
    for (let i = 0; i < 300; i++) {
      missing.push(time('Z'.repeat(43), live.key));
      wrong.push(time(live.record.id, 'Y'.repeat(43)));
    }
    const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    log.push(`timing (microseconds, median of 300): missing id ${median(missing).toFixed(0)}; wrong key ${median(wrong).toFixed(0)}`);
    endLink(live.record.id);
  });
});
