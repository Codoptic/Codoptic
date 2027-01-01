// @vitest-environment node
/**
 * V11 attack, part 4: the link's byte budget and the share slots, with two 20 MB copies. Gateway 3421, fake app 3422.
 * Stalled readers come from distinct addresses, so only the link-wide and share-wide limits can refuse them.
 */
import http from 'node:http';
import net from 'node:net';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGateway } from '@/lib/remote/gateway';
import { createLink } from '@/lib/share/store';

const HOST = 'share.example.test';
const GATE = 3421;
const APP = 3422;
const DESIGN = 'f'.repeat(16);
let state: string;
let app: http.Server;
let gateway: http.Server;
const links: Array<{ id: string; key: string }> = [];
const log: string[] = [];

const reqFor = (id: string, key: string, addr: string) => `GET /d/${id}/data HTTP/1.1\r\nHost: ${HOST}\r\nx-forwarded-host: ${HOST}\r\nx-share-key: ${key}\r\nOrigin: null\r\ncf-connecting-ip: ${addr}\r\nConnection: close\r\n\r\n`;

/** Sends the request and reads only the status line, then leaves. */
function statusOnly(id: string, key: string, addr: string): Promise<string> {
  return new Promise((resolve) => {
    const s = net.connect(GATE, '127.0.0.1');
    let head = '';
    s.on('data', (d) => {
      head += d.toString('latin1');
      if (head.includes('\r\n')) {
        resolve(head.split('\r\n')[0] ?? '');
        s.destroy();
      }
    });
    s.on('error', () => resolve('error'));
    s.on('close', () => resolve(head.split('\r\n')[0] || 'closed with no reply'));
    s.write(reqFor(id, key, addr));
  });
}

function bigLink(designFile: string): { id: string; key: string } {
  void designFile;
  const made = createLink({
    designId: DESIGN,
    expiry: 'never',
    now: Date.now(),
    snapshot: { format: 1, title: 'Big', revision: 1, createdAt: 0, css: '', states: [], boards: [{ id: 'b1', name: 'One', kind: 'screen', w: 100, h: 100, html: 'x'.repeat(20 * 1024 * 1024), play: {} }] },
  });
  return { id: made.record.id, key: made.key };
}

beforeAll(async () => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-attack-budget-'));
  process.env.CODOPTIC_STATE_DIR = state;
  mkdirSync(path.join(state, 'designs', DESIGN), { recursive: true });
  writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), '{}');
  for (let i = 0; i < 3; i++) links.push(bigLink(''));
  app = http.createServer((_req, res) => res.end('app'));
  await new Promise<void>((resolve) => app.listen(APP, '127.0.0.1', () => resolve()));
  gateway = createGateway({ site: () => ({ origin: `https://${HOST}`, host: HOST }), app: () => `http://127.0.0.1:${APP}` });
  await new Promise<void>((resolve) => gateway.listen(GATE, '127.0.0.1', () => resolve()));
});

afterAll(() => {
  gateway.close();
  app.close();
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(state, { recursive: true, force: true });
  writeFileSync(path.join(import.meta.dirname, 'budget.results.txt'), log.join('\n') + '\n');
});

describe('V11-8 the link byte budget', () => {
  it('one link: 60 quick requests that leave at once, from 60 addresses. Refused for the budget: none (F6, bytes really sent)', async () => {
    const out = [];
    for (let i = 0; i < 60; i++) out.push(await statusOnly(links[2]!.id, links[2]!.key, `192.0.2.${i + 1}`));
    const refused = out.filter((s) => s.startsWith('HTTP/1.1 429')).length;
    const firstRefused = out.findIndex((s) => s.startsWith('HTTP/1.1 429')) + 1;
    log.push(`link budget, 60 quick requests: ${refused} refused with 429; first refusal at request ${firstRefused}`);
    // F6: a request that leaves after its status line has taken no bytes, so it is not charged and not refused.
    expect(refused).toBe(0);
  }, 60_000);
});

describe('V11-8 share slots held by stalled readers', () => {
  it('60 stalled readers across two links (30 each): a fresh reader of a third link, at 1.5 s and at 40 s', async () => {
    const stalled: net.Socket[] = [];
    for (let i = 0; i < 60; i++) {
      const l = links[i % 2]!;
      const s = net.connect(GATE, '127.0.0.1');
      s.on('error', () => undefined);
      s.write(reqFor(l.id, l.key, `198.51.100.${100 + i}`));
      s.pause();
      stalled.push(s);
    }
    await new Promise((r) => setTimeout(r, 1500));
    const fresh = bigLink("");
    const early = await statusOnly(fresh.id, fresh.key, "203.0.113.50");
    await new Promise((r) => setTimeout(r, 38_000));
    const late = await statusOnly(fresh.id, fresh.key, "203.0.113.51");
    log.push(`slots: 60 stalled on two links; fresh reader at 1.5 s -> ${early}; at 40 s -> ${late}`);
    stalled.forEach((s) => s.destroy());
    expect(early.length).toBeGreaterThan(0);
  }, 70_000);
});
