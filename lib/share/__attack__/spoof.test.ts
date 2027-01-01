// @vitest-environment node
/**
 * V11 attack, part 10: the per-address limit keys on the cf-connecting-ip header. Gateway 3421, fake app 3422.
 * Measures whether changing that header gets around the limit (this holds only if the edge overwrites the header; see the report).
 */
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGateway } from '@/lib/remote/gateway';

const HOST = 'share.example.test';
const GATE = 3421;
const APP = 3422;
let state: string;
let app: http.Server;
let gateway: http.Server;
const log: string[] = [];

beforeAll(async () => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-attack-spoof-'));
  process.env.CODOPTIC_STATE_DIR = state;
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
  writeFileSync(path.join(import.meta.dirname, 'spoof.results.txt'), log.join('\n') + '\n');
});

const get = (addr: string) =>
  new Promise<number>((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: GATE, path: `/d/${'Q'.repeat(43)}`, agent: false, headers: { 'x-forwarded-host': HOST, 'cf-connecting-ip': addr } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    });
    req.on('error', () => resolve(0));
  });

describe('V11-8 the per-address limit', () => {
  for (let run = 1; run <= 3; run++) {
    it(`run ${run}: 1,300 requests from one address vs 1,300 with a new address each time`, async () => {
      let same429 = 0;
      for (let i = 0; i < 1300; i++) if ((await get('198.51.100.' + (100 + run))) === 429) same429 += 1;
      let rot429 = 0;
      for (let i = 0; i < 1300; i++) if ((await get(`203.0.${Math.floor(i / 250)}.${i % 250}`)) === 429) rot429 += 1;
      log.push(`per-address run ${run}: one address -> ${same429} refused; new address each request -> ${rot429} refused`);
      expect(same429).toBeGreaterThan(0);
    }, 90_000);
  }
});
