/**
 * The Word and SVG files opened by LibreOffice, through the project's own converter (renderToPdf) and reader (readDrawnPages).
 * Skipped, and said so, when LibreOffice is not installed.
 */
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SOFFICE_CANDIDATES, renderToPdf } from '@/lib/documents/render';
import { newDesign } from '../../template';
import type { Board, DesignElement, DesignNode } from '../../types';
import { checkDrawnPages, readDrawnPages } from '../drawnCheck';
import { exportWord } from '../docx';
import { exportBoardSvg } from '../svg';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], extra: Partial<DesignElement> = {}): DesignElement => ({ id, tag, style: {}, children, ...extra });

function threeBoards() {
  const design = newDesign('0123456789abcdef', 'Office check', 'screen', 0);
  const first = design.boards[0]!;
  const words: string[] = [];
  const make = (n: number): Board => {
    const h = `Board ${n} heading`;
    const p = `Paragraph for board ${n} with plain words.`;
    words.push(h, p, `Point ${n} one`, `Point ${n} two`);
    return {
      ...first,
      id: `b${n}`,
      name: `Screen ${n}`,
      root: el(`root${n}`, 'div', [
        el(`h${n}`, 'h2', [{ text: h }]),
        el(`p${n}`, 'p', [{ text: p }]),
        el(`ul${n}`, 'ul', [el(`li${n}a`, 'li', [{ text: `Point ${n} one` }]), el(`li${n}b`, 'li', [{ text: `Point ${n} two` }])]),
        el(`pic${n}`, 'img', [], { attrs: { src: 'asset:hero', alt: 'Hero' } }),
      ]),
    };
  };
  design.boards = [make(1), make(2), make(3)];
  return { design, words, assets: { hero: PNG } };
}

/** Skipped, with its name in the run's list, when LibreOffice is not on this Mac. */
const HAS_LIBREOFFICE = SOFFICE_CANDIDATES.some((c) => existsSync(c));

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

describe('the Word file, opened in LibreOffice', () => {
  it.runIf(HAS_LIBREOFFICE)('is three pages, with every string found in the PDF and no overlap or overflow', async () => {
    const { design, words, assets } = threeBoards();
    const { bytes } = await exportWord(design, design.boards.map((b) => b.id), assets);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'codesign-word-check-'));
    try {
      const file = path.join(dir, 'Office check.docx');
      await writeFile(file, bytes);
      const drawn = await renderToPdf(file);
      expect(drawn.ok, drawn.ok ? '' : drawn.reason).toBe(true);
      if (!drawn.ok) return;
      const pages = await readDrawnPages(drawn.pdf);
      expect(pages.length).toBeGreaterThanOrEqual(3);
      const text = norm(pages.flatMap((p) => p.boxes.map((b) => b.text)).join(' '));
      for (const w of words) expect(text).toContain(w);
      expect(checkDrawnPages(pages)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);
});

describe('the SVG file, opened in LibreOffice', () => {
  it.runIf(HAS_LIBREOFFICE)('keeps its words as text, and draws one page with them', async () => {
    const design = newDesign('0123456789abcdef', 'SVG office check', 'screen', 0);
    const board = design.boards[0]!;
    board.root.children = [
      el('title', 'h1', [{ text: 'Tom & <Jo> heading' }], { style: { margin: '0', color: 'rgb(20, 20, 20)', 'font-size': '40px' } }),
      el('card', 'div', [{ text: 'A card with some words that should wrap onto a second line when the box is narrow enough' }], { style: { width: '300px', height: '120px', 'border-radius': '12px', 'background-color': 'rgb(190, 220, 255)', padding: '12px' } }),
    ];
    const { svg } = await exportBoardSvg(design, board.id, {});
    const dir = await mkdtemp(path.join(os.tmpdir(), 'codesign-svg-check-'));
    try {
      const file = path.join(dir, 'Board.svg');
      await writeFile(file, svg);
      const drawn = await renderToPdf(file);
      expect(drawn.ok, drawn.ok ? '' : drawn.reason).toBe(true);
      if (!drawn.ok) return;
      const pages = await readDrawnPages(drawn.pdf);
      expect(pages.length).toBe(1);
      const text = norm(pages[0]!.boxes.map((b) => b.text).join(' '));
      expect(text).toContain('Tom & <Jo> heading');
      expect(text).toContain('narrow enough');
      // A line of the card's words must not run past the card's right edge, as drawn in the SVG itself.
      const rect = /<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)"[^>]*fill="rgb\(190, 220, 255\)"/.exec(svg);
      expect(rect).not.toBeNull();
      const scale = pages[0]!.width / 1440;
      // The card sits inside a group moved to its place on the board, so its position includes that group's translate.
      const moves = [...svg.slice(0, rect!.index).matchAll(/transform="matrix\(1 0 0 1 ([\d.]+) ([\d.]+)\)"/g)];
      const last = moves[moves.length - 1];
      const ox = last ? Number(last[1]) : 0;
      const oy = last ? Number(last[2]) : 0;
      const cardRight = (ox + Number(rect![1]) + Number(rect![3])) * scale;
      const cardTop = (oy + Number(rect![2])) * scale;
      const cardLines = pages[0]!.boxes.filter((b) => b.y0 >= cardTop - 1);
      expect(cardLines.length).toBeGreaterThan(0);
      for (const box of cardLines) expect(box.x1).toBeLessThanOrEqual(cardRight + 2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);
});
