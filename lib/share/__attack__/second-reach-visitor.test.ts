// @vitest-environment node
/**
 * Second attack, parts A and E: what a visitor gets back (headers, texts, sizes, timing), Update during reads, 5,000 links,
 * metadata in an MP4. Gateway 3441 and a fake app on 3442 (counts its requests; must stay 0). Temporary state folder. Run 3 times.
 */
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGateway } from '@/lib/remote/gateway';
import { cleanPicture } from '@/lib/share/clean';
import { createLink, endLink, listLinks, openLink, updateLink } from '@/lib/share/store';
import type { ShareSnapshot } from '@/lib/share/snapshot';

const SCRATCH = path.join(process.env.ATTACK_SCRATCH ?? os.tmpdir(), 'e');
const GATE = 3441;
const APP = 3442;
const HOST = 'share.example.test';
const DESIGN = '4'.repeat(16);
let state: string;
let app: http.Server;
let gateway: http.Server;
let appHits = 0;
const LOG: string[] = [];

const snap = (title: string, fill: string, size: number): ShareSnapshot => ({ format: 1, title, revision: 1, createdAt: 0, css: '', states: [], boards: [{ id: 'b1', name: 'One', kind: 'screen', w: 100, h: 100, html: fill.repeat(size), play: {} }] });

interface Got {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  ms: number;
}
function get(p: string, headers: Record<string, string>, method = 'GET', body?: string): Promise<Got> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const req = http.request({ host: '127.0.0.1', port: GATE, path: p, method, headers: { host: HOST, 'x-forwarded-host': HOST, ...headers } }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts), ms: performance.now() - started }));
      res.on('error', reject);
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length * 0.95)] ?? 0;

beforeAll(async () => {
  state = process.env.CODOPTIC_STATE_DIR ?? '';
  mkdirSync(path.join(state, 'designs', DESIGN), { recursive: true });
  writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), '{}');
  app = http.createServer((_req, res) => {
    appHits += 1;
    res.end('app');
  });
  await new Promise<void>((resolve) => app.listen(APP, '127.0.0.1', () => resolve()));
  gateway = createGateway({ site: () => ({ origin: `https://${HOST}`, host: HOST }), app: () => `http://127.0.0.1:${APP}` });
  await new Promise<void>((resolve) => gateway.listen(GATE, '127.0.0.1', () => resolve()));
});

afterAll(() => {
  gateway.close();
  app.close();
  mkdirSync(SCRATCH, { recursive: true });
  LOG.push(`fake app requests across all runs: ${appHits}`);
  writeFileSync(path.join(SCRATCH, 'second-reach-visitor.results.txt'), LOG.join('\n') + '\n');
});

describe('second attack E: what a visitor gets back', () => {
  for (let run = 1; run <= 3; run++) {
    it(`run ${run}: headers, texts, sizes and timing, wrong key against missing link`, async () => {
      if (run > 1) await new Promise((r) => setTimeout(r, 61_000));
      const { record, key } = createLink({ designId: DESIGN, snapshot: snap(`T${run}`, 'x', 500), expiry: 'never' });
      const wrong = randomBytes(32).toString('base64url');
      const missing = randomBytes(32).toString('base64url');
      const ended = createLink({ designId: DESIGN, snapshot: snap('E', 'e', 10), expiry: 'never' });
      endLink(ended.record.id);
      const cases: Array<[string, string, Record<string, string>, string?]> = [
        ['missing id, right-looking key', `/d/${missing}/data`, { 'x-share-key': key, origin: 'null' }],
        ['right id, wrong key', `/d/${record.id}/data`, { 'x-share-key': wrong, origin: 'null' }],
        ['right id, no key', `/d/${record.id}/data`, { origin: 'null' }],
        ['right id, key in query', `/d/${record.id}/data?k=${key}`, { origin: 'null' }],
        ['ended link, its own key', `/d/${ended.record.id}/data`, { 'x-share-key': ended.key, origin: 'null' }],
        ['comments, wrong key', `/d/${record.id}/comments`, { 'x-share-key': wrong, origin: 'null' }],
        ['comments, missing id', `/d/${missing}/comments`, { 'x-share-key': wrong, origin: 'null' }],
        ['comment POST, wrong key', `/d/${record.id}/comments`, { 'x-share-key': wrong, origin: 'null', 'content-type': 'application/json' }, '{"text":"hi"}'],
        ['right link, right key (200)', `/d/${record.id}/data`, { 'x-share-key': key, origin: 'null' }],
      ];
      const rows: string[] = [];
      const texts = new Map<string, string[]>();
      for (const [label, p, h, body] of cases) {
        const got = await get(p, h, body ? 'POST' : 'GET', body);
        const hdrs = Object.entries(got.headers).filter(([k]) => k !== 'date' && k !== 'connection' && k !== 'keep-alive').map(([k, v]) => `${k}: ${v}`).sort().join('; ');
        const text = got.body.length < 300 ? got.body.toString('utf8') : `[${got.body.length} bytes]`;
        rows.push(`${label}: status ${got.status}, ${got.body.length} bytes, headers {${hdrs}}, body ${text}`);
        const group = got.status === 404 ? 'not-here' : label;
        texts.set(group, [...(texts.get(group) ?? []), `${got.status}|${text}|${hdrs}`]);
      }
      // The three refusals the visitor must not tell apart: missing id, wrong key, no key, key in the query, ended link.
      const refusals = ['missing id, right-looking key', 'right id, wrong key', 'right id, no key', 'right id, key in query', 'ended link, its own key'];
      const sameRefusal = new Set<string>();
      for (const [label, p, h, body] of cases) {
        if (!refusals.includes(label)) continue;
        const got = await get(p, h, body ? 'POST' : 'GET', body);
        sameRefusal.add(`${got.status}|${got.body.toString('utf8')}|${Object.entries(got.headers).filter(([k]) => k !== 'date' && k !== 'connection' && k !== 'keep-alive').map(([k, v]) => `${k}:${v}`).sort().join(';')}`);
      }
      // Timing: a missing id against a wrong key, 200 each, over HTTP.
      const tMissing: number[] = [];
      const tWrong: number[] = [];
      for (let i = 0; i < 200; i++) {
        tMissing.push((await get(`/d/${missing}/data`, { 'x-share-key': wrong, origin: 'null' })).ms);
        tWrong.push((await get(`/d/${record.id}/data`, { 'x-share-key': wrong, origin: 'null' })).ms);
      }
      LOG.push(`E1 run ${run}: ${rows.join(' || ')}`);
      LOG.push(`E1 run ${run}: distinct refusal answers (status|body|headers) across the five refusal cases: ${sameRefusal.size} (want 1)`);
      LOG.push(`E1 run ${run}: timing over 200 each, missing id median ${median(tMissing).toFixed(2)} ms p95 ${p95(tMissing).toFixed(2)} ms; wrong key median ${median(tWrong).toFixed(2)} ms p95 ${p95(tWrong).toFixed(2)} ms`);
      expect(sameRefusal.size).toBe(1);
    }, 180_000);

    it(`run ${run}: the visitor page is the same for every id`, async () => {
      const { record } = createLink({ designId: DESIGN, snapshot: snap('P', 'p', 5), expiry: 'never' });
      const a = await get(`/d/${record.id}`, {});
      const b = await get(`/d/${randomBytes(32).toString('base64url')}`, {});
      const hash = (x: Buffer) => createHash('sha256').update(x).digest('hex').slice(0, 16);
      const head = (g: Got) => `${g.status} ${g.body.length}b sha ${hash(g.body)} csp ${String(g.headers['content-security-policy']).slice(0, 160)} hdr ${Object.keys(g.headers).sort().join(',')}`;
      LOG.push(`E2 run ${run}: page real id: ${head(a)}`);
      LOG.push(`E2 run ${run}: page missing id: ${head(b)}`);
      expect(hash(a.body)).toBe(hash(b.body));
    }, 60_000);

    it(`run ${run}: Update during 200 reads: no torn copy, no old picture with new text`, async () => {
      const { record, key } = createLink({ designId: DESIGN, snapshot: snap('OLD', 'O', 60_000), expiry: 'never' });
      const reads: Got[] = [];
      let updates = 0;
      const flip = setInterval(() => {
        updates += 1;
        const nextOld = updates % 2 === 0;
        updateLink(record.id, nextOld ? snap('OLD', 'O', 60_000) : snap('NEW', 'N', 80_000));
      }, 2);
      try {
        for (let batch = 0; batch < 5; batch++) {
          const group = await Promise.all(Array.from({ length: 40 }, () => get(`/d/${record.id}/data`, { 'x-share-key': key, origin: 'null' })));
          reads.push(...group);
          await new Promise((r) => setTimeout(r, 5));
        }
      } finally {
        clearInterval(flip);
      }
      let ok = 0;
      let busy = 0;
      let torn = 0;
      let mismatchedLength = 0;
      for (const g of reads) {
        if (g.status === 503 || g.status === 429) {
          busy += 1;
          continue;
        }
        if (g.status !== 200) continue;
        ok += 1;
        if (Number(g.headers['content-length']) !== g.body.length) mismatchedLength += 1;
        const text = g.body.toString('utf8');
        const hasO = text.includes('O'.repeat(200));
        const hasN = text.includes('N'.repeat(200));
        if ((hasO && hasN) || (!hasO && !hasN) || (text.includes('"title":"OLD"') && hasN) || (text.includes('"title":"NEW"') && hasO)) torn += 1;
      }
      LOG.push(`A1 run ${run}: Update flips ${updates}; reads ${reads.length}: 200 ${ok}, refused busy ${busy}; content-length mismatches ${mismatchedLength}; torn or mixed copies ${torn}`);
      expect(mismatchedLength).toBe(0);
      expect(torn).toBe(0);
      endLink(record.id);
    }, 180_000);

    it(`run ${run}: 5,000 links in the links file, and what one visitor request costs`, async () => {
      const real = createLink({ designId: DESIGN, snapshot: snap('REAL', 'r', 200), expiry: 'never' });
      const file = path.join(state, 'share', 'links.json');
      const records = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>;
      const template = records[real.record.id]!;
      for (let i = 0; i < 5000; i++) {
        const id = randomBytes(32).toString('base64url');
        records[id] = { ...template, id, keyHash: createHash('sha256').update(randomBytes(32)).digest('hex'), key: null, endedAt: 1, expiresAt: null };
      }
      writeFileSync(file, JSON.stringify(records));
      const size = statSync(file).size;
      const openTimes: number[] = [];
      for (let i = 0; i < 30; i++) {
        const t = performance.now();
        openLink(real.record.id, real.key);
        openTimes.push(performance.now() - t);
      }
      const httpTimes: number[] = [];
      for (let i = 0; i < 30; i++) httpTimes.push((await get(`/d/${real.record.id}/data`, { 'x-share-key': real.key, origin: 'null' })).ms);
      const t0 = performance.now();
      const n = listLinks(DESIGN).length;
      const listMs = performance.now() - t0;
      LOG.push(`A2 run ${run}: links.json ${size} bytes with ${Object.keys(records).length} records; openLink median ${median(openTimes).toFixed(2)} ms; visitor GET median ${median(httpTimes).toFixed(2)} ms p95 ${p95(httpTimes).toFixed(2)} ms; owner list ${n} links in ${listMs.toFixed(1)} ms`);
      // Put the file back to the real link only, so the next run starts clean.
      writeFileSync(file, JSON.stringify({ [real.record.id]: records[real.record.id] }));
      endLink(real.record.id);
    }, 180_000);

    it(`run ${run}: metadata in an MP4 that a person shares`, async () => {
      const mp4 = path.join(state, `plant-${run}.mp4`);
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=64x64:d=0.5', '-metadata', `title=PLANTMP4TITLE${run}`, '-metadata', `artist=PLANTMP4ARTIST${run}`, '-metadata', `comment=PLANTMP4COMMENT${run}`, '-y', mp4]);
      const input = readFileSync(mp4);
      const carries = ['PLANTMP4TITLE', 'PLANTMP4ARTIST', 'PLANTMP4COMMENT'].filter((w) => input.toString('latin1').includes(w));
      const cleaned = await cleanPicture(input, 'video/mp4');
      const out = cleaned ? cleaned.bytes.toString('latin1') : '';
      const left = cleaned ? ['PLANTMP4TITLE', 'PLANTMP4ARTIST', 'PLANTMP4COMMENT'].filter((w) => out.includes(w)) : [];
      LOG.push(`A3 run ${run}: input carries ${carries.join(',') || 'none'} (${input.length} bytes); cleaning ${cleaned ? 'returned a video of ' + cleaned.bytes.length + ' bytes' : 'returned nothing (video left out)'}; words still in the cleaned video: ${left.join(',') || 'none'}`);
      rmSync(mp4, { force: true });
      expect(left).toEqual([]);
    }, 60_000);
  }
});
