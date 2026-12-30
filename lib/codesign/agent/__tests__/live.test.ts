// @vitest-environment node
/**
 * Live runs: the real agent on free models only (FreeRouter and NVIDIA NIM), ten briefs each. Skipped unless CODESIGN_LIVE is set.
 * Keys are read by the app's own provider code on the server path; this file never reads or prints one.
 * Output: <home>/Downloads/codoptic-agent-bench/codesign-real/<model>/<brief>/ with boards as PNG, findings, a log and a contact sheet.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkDesign } from '../../checks';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { createDesign, readDesign } from '../../store';
import { runTurnWithRepair } from '../repair';
import type { AgentEvent } from '../loop';
import { LIVE_BRIEFS, type LiveBrief } from './live-briefs';

const LIVE = process.env.CODESIGN_LIVE === '1';
const OUT = path.join(os.homedir(), 'Downloads', 'codoptic-agent-bench', 'codesign-real');
const MODELS = [
  { label: 'freerouter', providerId: 'freerouter' as const, model: undefined },
  { label: 'nvidia-nemotron', providerId: 'nvidia' as const, model: 'nvidia/nemotron-3-ultra-550b-a55b' },
];
/** The NVIDIA model that reads pictures. The text model above answers "multimodal processing is not enabled" to a picture. */
const NVIDIA_VISION = 'nvidia/nemotron-3.5-super-vl-120b-a12b';

/** A plain 64 by 64 PNG: a sky-blue field with a sand-coloured band, as a stand-in reference photo. */
function referencePng(): Buffer {
  const w = 64;
  const h = 64;
  const rows: Buffer[] = [];
  for (let y = 0; y < h; y += 1) {
    const row = Buffer.alloc(1 + w * 3);
    for (let x = 0; x < w; x += 1) {
      const sand = y > 40;
      row[1 + x * 3] = sand ? 216 : 90;
      row[2 + x * 3] = sand ? 190 : 150;
      row[3 + x * 3] = sand ? 130 : 210;
    }
    rows.push(row);
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf: Buffer) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

interface Log { at: number; event: AgentEvent }

async function runBrief(model: (typeof MODELS)[number], brief: LiveBrief, dir: string): Promise<Record<string, unknown>> {
  await mkdir(dir, { recursive: true });
  const started = Date.now();
  const made = await createDesign({ title: brief.slug });
  const log: Log[] = [];
  const emit = (event: AgentEvent) => log.push({ at: Date.now() - started, event });
  const input = {
    message: brief.text,
    providerId: model.providerId,
    model: brief.picture && model.providerId === 'nvidia' ? NVIDIA_VISION : model.model,
    attachments: brief.picture ? [{ name: 'reference.png', data: referencePng().toString('base64') }] : undefined,
  };
  let error: string | undefined;
  let result: Awaited<ReturnType<typeof runTurnWithRepair>> | undefined;
  try {
    result = await runTurnWithRepair(made.id, input, emit);
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  const seconds = Math.round((Date.now() - started) / 1000);
  const design = (await readDesign(made.id))!;
  const browser = await openBrowser();
  const findings: unknown[] = [];
  try {
    for (const board of design.boards) {
      const drawn = await drawBoard(design, board.id, { browser, picture: true });
      if (drawn.png) await writeFile(path.join(dir, `${board.id}-${board.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`), drawn.png);
      const covers = { [board.id]: drawn.covers };
      findings.push(...checkDesign({ design, measured: [drawn.boxes], covers }).filter((f) => f.board === board.id));
    }
  } finally {
    await closeBrowser(browser);
  }
  const tools = log.filter((l) => l.event.type === 'tool');
  const repairRounds = result ? Object.values(result.repair).reduce((n, r) => n + r.rounds, 0) : 0;
  const firstBoard = log.find((l) => l.event.type === 'tool' && l.event.name === 'fill_board' && l.event.ok);
  const meta = {
    model: model.label,
    brief: brief.slug,
    seconds,
    secondsToFirstBoard: firstBoard ? Math.round(firstBoard.at / 1000) : null,
    reason: result?.turn.reason ?? 'error',
    error: error ?? result?.turn.message ?? (result?.turn.reason === 'error' ? (log.map((l) => l.event).findLast((e) => e.type === 'done' && e.reason === 'error') as { message?: string } | undefined)?.message : undefined),
    changedDesign: result?.turn.saved?.ok === true,
    boards: design.boards.map((b) => ({ id: b.id, name: b.name, kind: b.kind, w: b.w, h: b.h })),
    toolCalls: tools.length,
    toolErrors: tools.filter((t) => t.event.type === 'tool' && !t.event.ok).length,
    repairRounds,
    repair: result ? Object.fromEntries(Object.entries(result.repair).map(([id, r]) => [id, { status: r.status, rounds: r.rounds, faults: r.faults.map((f) => f.text) }])) : {},
    findingsAfterRepair: findings,
    answer: result?.turn.text ?? '',
  };
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
  await writeFile(path.join(dir, 'log.json'), JSON.stringify(log, null, 2));
  return meta;
}

describe.skipIf(!LIVE)('live design runs on free models', () => {
  let scratch: string;
  beforeAll(async () => {
    scratch = await mkdtemp(path.join(os.tmpdir(), 'codesign-live-'));
    process.env.CODOPTIC_STATE_DIR = scratch;
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(scratch, { recursive: true, force: true });
  });

  // CODESIGN_MODEL and CODESIGN_BRIEFS (slugs, comma-separated) narrow a run. Each brief is its own test: a slow one loses only itself.
  const wanted = (process.env.CODESIGN_BRIEFS ?? '').split(',').filter(Boolean);
  for (const model of MODELS.filter((m) => !process.env.CODESIGN_MODEL || m.label === process.env.CODESIGN_MODEL)) {
    for (const brief of LIVE_BRIEFS.filter((b) => wanted.length === 0 || wanted.includes(b.slug))) {
      it(`${model.label}: ${brief.slug}`, async () => {
        const meta = await runBrief(model, brief, path.join(OUT, model.label, brief.slug));
        console.log(JSON.stringify({ brief: meta.brief, seconds: meta.seconds, reason: meta.reason, error: meta.error, boards: (meta.boards as unknown[]).length, toolCalls: meta.toolCalls, toolErrors: meta.toolErrors, repairRounds: meta.repairRounds, findings: (meta.findingsAfterRepair as unknown[]).length }));
        expect(meta.error, 'the run ended without an error').toBeUndefined();
        expect(meta.changedDesign, 'the agent saved a design').toBe(true);
      }, 30 * 60 * 1000);
    }
  }
});
