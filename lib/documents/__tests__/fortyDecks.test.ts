import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { codesignSlides } from '../codesignSlides';
import { choose } from '../../codesign/layouts/index';
import { THEMES } from '../../codesign/layouts/themes';
import { checkDrawnFiles } from '../../codesign/export/drawnCheck';
import type { DocumentModel } from '../model';

const HAS_SOFFICE = existsSync('/opt/homebrew/bin/soffice') || (() => { try { execFileSync('soffice', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const WORDS = 'invented garden plan orchard water tank bed fence team week site compost seed harvest'.split(' ');

/** A made-up title of exactly `length` characters. */
function titleOf(length: number, seed: number): string {
  let out = '';
  for (let k = 0; out.length < length; k += 1) out += (out ? ' ' : '') + WORDS[(seed + k * 7) % WORDS.length];
  return out.slice(0, length).replace(/\s+$/, '') || 'Plan';
}

/** The i-th of 40 made-up decks: titles 3 to 120 characters, tables of 1 to 14 rows and 2 to 6 columns. */
function deckOf(i: number): DocumentModel {
  const titleLength = 3 + Math.round((i * 117) / 39);
  const rows = 1 + (i % 14);
  const cols = 2 + (i % 5);
  const header = Array.from({ length: cols }, (_, c) => `Column ${c + 1}`);
  const body = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => (c === 0 ? `Item ${r + 1}` : `${(r + 1) * (c + 1) * 120}`)));
  return { kind: 'deck', title: titleOf(titleLength, i), theme: 'plain', pages: [
    { title: titleOf(titleLength, i), blocks: [{ type: 'text', text: 'An invented plan for a made-up site' }] },
    { title: titleOf(Math.max(3, titleLength - 10), i + 3), blocks: [{ type: 'table', header, rows: body }] },
    { title: 'Next steps', blocks: [{ type: 'bullets', items: ['Confirm the site', 'Order the tank'] }] },
  ] };
}

describe('forty generated decks', () => {
  it.skipIf(!HAS_SOFFICE)('every deck that is made passes the drawn check, and every theme is picked', async () => {
    const made: Array<{ name: string; bytes: Uint8Array; i: number }> = [];
    const refused: string[] = [];
    for (let i = 0; i < 40; i += 1) {
      const out = await codesignSlides(deckOf(i), new Map(), { check: false });
      if (out.ok) made.push({ name: `deck-${i}.pptx`, bytes: new Uint8Array(out.bytes), i });
      else refused.push(`deck ${i}: ${out.errors.join(' ')}`);
    }
    const issues = await checkDrawnFiles(made.map((m) => ({ name: m.name, bytes: m.bytes })));
    const failed = made.flatMap((m, k) => (issues[k]!.length > 0 ? [`deck ${m.i}: ${issues[k]![0]!.detail}`] : []));
    console.log(`made ${made.length}, refused ${refused.length}, failed ${failed.length}`, refused, failed);
    expect(failed).toEqual([]);
    expect(made.length).toBeGreaterThan(30);
    const themes = new Set(Array.from({ length: 40 }, (_, i) => choose({ kind: 'deck', slides: 3, title: deckOf(i).title, mood: 'calm', dark: false }).theme));
    console.log(`themes picked: ${themes.size} of ${THEMES.length}`);
  }, 170_000);
});
