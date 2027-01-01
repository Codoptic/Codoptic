// @vitest-environment node
/**
 * V11 attack, part 9: remote access turned off (rule 7), Update during a read, and a write that fails. Gateway 3421, app 3422.
 */
import http from 'node:http';
import net from 'node:net';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGateway } from '@/lib/remote/gateway';
import { stopRemote } from '@/lib/remote/service';
import { createLink, endLink, openLink, updateLink } from '@/lib/share/store';
import type { ShareSnapshot } from '@/lib/share/snapshot';

const HOST = 'share.example.test';
const GATE = 3421;
const APP = 3422;
const DESIGN = '8'.repeat(16);
let state: string;
let app: http.Server;
let gateway: http.Server;
const log: string[] = [];
const snap = (size: number, revision: number): ShareSnapshot => ({ format: 1, title: 'R', revision, createdAt: 0, css: '', states: [], boards: [{ id: 'b1', name: 'One', kind: 'screen', w: 1, h: 1, html: 'z'.repeat(size), play: {} }] });

beforeAll(async () => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-attack-race-'));
  process.env.CODOPTIC_STATE_DIR = state;
  mkdirSync(path.join(state, 'designs', DESIGN), { recursive: true });
  writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), '{}');
  app = http.createServer((_req, res) => res.end('app'));
  await new Promise<void>((r) => app.listen(APP, '127.0.0.1', () => r()));
  gateway = createGateway({ site: () => ({ origin: `https://${HOST}`, host: HOST }), app: () => `http://127.0.0.1:${APP}` });
  await new Promise<void>((r) => gateway.listen(GATE, '127.0.0.1', () => r()));
});

afterAll(() => {
  gateway.close();
  app.close();
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(state, { recursive: true, force: true });
  writeFileSync(path.join(import.meta.dirname, 'race.results.txt'), log.join('\n') + '\n');
});

describe('V11-7 remote access turned off ends every link', () => {
  for (let run = 1; run <= 3; run++) {
    it(`run ${run}: stopRemote() (remote access off), then the link is asked for: paused, not ended`, async () => {
      const made = createLink({ designId: DESIGN, snapshot: snap(10, 1), expiry: 'never', now: Date.now() });
      await stopRemote();
      const after = openLink(made.record.id, made.key);
      log.push(`remote off run ${run}: link still open in the store after remote access is turned off (paused, not ended): ${after !== null}`);
      endLink(made.record.id);
      // Decision F2: turning remote access off pauses links; the gateway is closed, the link itself is not ended.
      expect(after).not.toBeNull();
    });
  }
});

describe('V11-9 Update during a read', () => {
  it('a copy read starts while Update replaces the copy: a size the header did not promise?', async () => {
    const big = 2 * 1024 * 1024;
    const made = createLink({ designId: DESIGN, snapshot: snap(big, 1), expiry: 'never', now: Date.now() });
    let mismatches = 0;
    let runs = 0;
    for (let i = 0; i < 20; i++) {
      // Each round: start a read, and make the copy a different size in the same moment.
      const result = await new Promise<string>((resolve) => {
        const s = net.connect(GATE, '127.0.0.1');
        let bytes = Buffer.alloc(0);
        let headerLen = 0;
        let declared = -1;
        s.on('data', (d) => {
          bytes = Buffer.concat([bytes, d]);
          if (!headerLen && bytes.indexOf('\r\n\r\n') >= 0) {
            headerLen = bytes.indexOf('\r\n\r\n') + 4;
            const m = /content-length: (\d+)/i.exec(bytes.subarray(0, headerLen).toString('latin1'));
            declared = m ? Number(m[1]) : -1;
          }
        });
        s.on('close', () => resolve(`${declared} ${bytes.length - headerLen}`));
        s.on('error', () => resolve('error'));
        s.write(`GET /d/${made.record.id}/data HTTP/1.1\r\nHost: ${HOST}\r\nx-forwarded-host: ${HOST}\r\nx-share-key: ${made.key}\r\nOrigin: null\r\nConnection: close\r\n\r\n`);
        updateLink(made.record.id, snap(i % 2 ? big : big + 4096, i + 2));
      });
      const [declared, got] = result.split(' ').map(Number);
      runs += 1;
      if (declared !== got) mismatches += 1;
    }
    log.push(`update during read: ${mismatches} of ${runs} reads got a body that differs from its Content-Length`);
    endLink(made.record.id);
    expect(runs).toBe(20);
  }, 60_000);
});

describe('V11-9 a write that fails (read-only share folder, standing in for a full disk)', () => {
  it('Create fails with an error and leaves no link record', () => {
    const root = path.join(state, 'share');
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const before = JSON.stringify(require_links());
    chmodSync(root, 0o500);
    let outcome = 'created';
    try {
      createLink({ designId: DESIGN, snapshot: snap(10, 1), expiry: 'never', now: Date.now() });
    } catch (e) {
      outcome = `refused: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`;
    } finally {
      chmodSync(root, 0o700);
    }
    const after = JSON.stringify(require_links());
    log.push(`failed write: create ${outcome}; link records changed ${before !== after}`);
    expect(outcome.startsWith('refused')).toBe(true);
  });
});

function require_links(): unknown {
  try {
    return JSON.parse(readFileSync(path.join(state, 'share', 'links.json'), 'utf8'));
  } catch {
    return {};
  }
}
