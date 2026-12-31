// @vitest-environment node
/**
 * Five changes by chat on three designs, on free models only. Skipped unless CODESIGN_LIVE is set, and run by the same runner as
 * live.test.ts. Each design is made from a brief, then changed by follow-up turns on the same design. A change counts as done
 * only when the stored design shows it, not when the reply says so.
 * Output: <home>/Downloads/codoptic-agent-bench/codesign-real/<model>/chat-<design>/ with a PNG of each board after each change and a meta.json.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { createDesign, readDesign } from '../../store';
import type { Design } from '../../types';
import { runTurnWithRepair } from '../repair';
import { LIVE_BRIEFS } from './live-briefs';
import { closeMeasure } from '../measure-filled';

const LIVE = process.env.CODESIGN_LIVE === '1';
const MODEL = (process.env.CODESIGN_MODEL ?? 'freerouter') as 'freerouter' | 'nvidia-nemotron';
const OUT = path.join(os.homedir(), 'Downloads', 'codoptic-agent-bench', 'codesign-real', MODEL);
const PROVIDER = MODEL === 'freerouter' ? ('freerouter' as const) : ('nvidia' as const);
const NVIDIA_VISION = 'nvidia/nemotron-3.5-super-vl-120b-a12b';

/** The same stand-in photo the live runs use: a sky field over a sand band, 64 by 64. */
const PHOTO = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const brief = (slug: string) => LIVE_BRIEFS.find((b) => b.slug === slug)!.text;

/** The words a board shows, joined, so a check compares what a reader sees rather than the markup. */
function wordsOf(d: Design, boardIndex = 0): string {
  const out: string[] = [];
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object') return;
    const node = n as { text?: string; children?: unknown[] };
    if (typeof node.text === 'string') out.push(node.text);
    for (const c of node.children ?? []) walk(c);
  };
  walk(d.boards[boardIndex]?.root);
  return out.join(' ');
}

interface Change {
  /** The person's words, as typed. */
  say: string;
  /** What the stored design must show. Returns a short reason when it does not. */
  check: (before: Design, after: Design) => string | undefined;
  attach?: Array<{ name: string; data: string }>;
}

const DESIGNS: Array<{ slug: string; brief: string; changes: Change[] }> = [
  {
    slug: 'pitch-deck',
    brief: brief('pitch-deck'),
    changes: [
      {
        say: 'Add a slide about costs after the traction slide.',
        check: (b, a) => (a.boards.length === b.boards.length + 1 && a.boards.some((x) => /cost/i.test(JSON.stringify(x.root))) ? undefined : `expected one more board about costs; boards ${b.boards.length} to ${a.boards.length}`),
      },
      {
        say: 'Make the title on the cover shorter.',
        check: (b, a) => (wordsOf(a).length < wordsOf(b).length ? undefined : `the cover words did not get shorter: ${wordsOf(b).length} to ${wordsOf(a).length} characters`),
      },
    ],
  },
  {
    slug: 'event-poster',
    brief: brief('event-poster'),
    changes: [
      {
        say: 'Give it a darker look.',
        check: (b, a) => {
          const paper = (d: Design) => d.tokens.find((t) => t.name === 'colour-paper')?.value;
          return paper(a) !== paper(b) ? undefined : 'the paper colour did not change';
        },
      },
    ],
  },
  {
    slug: 'reference-picture',
    brief: brief('reference-picture'),
    changes: [
      {
        say: 'Swap the picture for the one I have just attached.',
        attach: [{ name: 'new-photo.png', data: PHOTO }],
        check: (b, a) => (Object.keys(a.assets).length > Object.keys(b.assets).length ? undefined : 'no new picture was kept'),
      },
      {
        say: 'Make the headline shorter.',
        check: (b, a) => (wordsOf(a).length < wordsOf(b).length ? undefined : `the headline did not get shorter: ${wordsOf(b).length} to ${wordsOf(a).length} characters`),
      },
    ],
  },
];

async function snapshot(designId: string, dir: string, label: string): Promise<Design> {
  const design = (await readDesign(designId))!;
  await mkdir(dir, { recursive: true });
  const browser = await openBrowser();
  try {
    for (const board of design.boards) {
      const drawn = await drawBoard(design, board.id, { browser, picture: true });
      if (drawn.png) await writeFile(path.join(dir, `${label}-${board.id}.png`), drawn.png);
    }
  } finally {
    await closeBrowser(browser);
  }
  return design;
}

describe.skipIf(!LIVE)('chat changes on free models', () => {
  let scratch: string;
  beforeAll(async () => {
    scratch = await mkdtemp(path.join(os.tmpdir(), 'codesign-chat-'));
    process.env.CODOPTIC_STATE_DIR = scratch;
  });
  afterAll(async () => {
    await closeMeasure();
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(scratch, { recursive: true, force: true });
  });

  for (const design of DESIGNS) {
    it(`${MODEL}: ${design.slug}, ${design.changes.length} change(s) by chat`, async () => {
      const dir = path.join(OUT, `chat-${design.slug}`);
      const made = await createDesign({ title: design.slug });
      const results: Array<Record<string, unknown>> = [];
      const first = await runTurnWithRepair(made.id, { message: design.brief, providerId: PROVIDER, model: MODEL === 'nvidia-nemotron' && design.slug === 'reference-picture' ? NVIDIA_VISION : undefined, attachments: design.slug === 'reference-picture' ? [{ name: 'fernleaf.png', data: PHOTO }] : undefined }, () => undefined);
      let before = await snapshot(made.id, dir, 'start');
      results.push({ turn: 'brief', reason: first.turn.reason, boards: before.boards.map((b) => b.name) });
      for (const [i, change] of design.changes.entries()) {
        const started = Date.now();
        const turn = await runTurnWithRepair(made.id, { message: change.say, providerId: PROVIDER, model: MODEL === 'nvidia-nemotron' && change.attach ? NVIDIA_VISION : undefined, attachments: change.attach, lastSeenRevision: before.revision }, () => undefined);
        const seconds = Math.round((Date.now() - started) / 1000);
        const after = await snapshot(made.id, dir, `change-${i + 1}`);
        const problem = change.check(before, after);
        results.push({ say: change.say, seconds, reason: turn.turn.reason, saved: turn.turn.saved?.ok === true, answer: turn.turn.text.slice(0, 300), problem: problem ?? null });
        before = after;
      }
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'meta.json'), JSON.stringify(results, null, 2));
      console.log(JSON.stringify({ design: design.slug, results }));
      for (const r of results.slice(1)) expect(r.problem, String(r.say)).toBeNull();
    }, 40 * 60 * 1000);
  }
});
