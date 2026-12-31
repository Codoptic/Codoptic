import { describe, expect, it } from 'vitest';
import { clearSpot, boardInView, iconSizeFor, insertSizeFor, placeAt, textSizeFor, visibleSpot } from './insertScale';

const slide = { kind: 'slide', w: 1920, h: 1080 };
const poster = { kind: 'poster', w: 1000, h: 1000 };
const social = { kind: 'social', w: 1080, h: 1080 };
const phone = { kind: 'screen', w: 390, h: 844 };
const doc = { kind: 'document', w: 794, h: 1123 };

describe('text size', () => {
  it('is about a twentieth of the shorter side on slides, posters and posts', () => {
    expect(textSizeFor(slide)).toBe(54);
    expect(textSizeFor(poster)).toBe(50);
    expect(textSizeFor(social)).toBe(54);
  });

  it('is the normal body size on phone, web and document boards', () => {
    expect(textSizeFor(phone)).toBe(16);
    expect(textSizeFor(doc)).toBe(16);
    expect(textSizeFor({ kind: 'free', w: 800, h: 600 })).toBe(16);
  });
});

describe('the size of a new element', () => {
  it('makes a text box wide enough for a short heading on one line, at the board size', () => {
    const s = insertSizeFor('text', slide);
    expect(s.h).toBeGreaterThanOrEqual(54);
    expect(s.w).toBeGreaterThanOrEqual(54 * 12);
    expect(s.w).toBeLessThanOrEqual(slide.w);
  });

  it('keeps a phone text box inside the phone width', () => {
    const s = insertSizeFor('text', phone);
    expect(s.w).toBeLessThanOrEqual(phone.w);
    expect(s.w).toBeGreaterThanOrEqual(16 * 12);
  });

  it('scales shapes, lines and charts to the board', () => {
    expect(insertSizeFor('rectangle', slide).w).toBeGreaterThan(insertSizeFor('rectangle', phone).w);
    expect(insertSizeFor('circle', slide).w).toBeGreaterThan(120);
    expect(insertSizeFor('line', slide).h).toBeGreaterThan(2);
    expect(insertSizeFor('line', phone).h).toBe(2);
  });

  it('sizes icons to the board, between a usable minimum and a large maximum', () => {
    expect(iconSizeFor(slide)).toBe(90);
    expect(iconSizeFor(phone)).toBe(32);
    expect(iconSizeFor({ kind: 'screen', w: 100, h: 100 })).toBe(24);
    expect(iconSizeFor({ kind: 'poster', w: 4000, h: 4000 })).toBe(240);
  });
});

describe('where a new element goes on a phone', () => {
  const board = { x: 0, y: 0, w: 390, h: 844 };
  const size = { w: 200, h: 40 };

  it('goes in the middle of the part of the board that is in view, not the middle of the board', () => {
    // The view shows only the top 300 board pixels.
    const view = { x: 0, y: 0, w: 390, h: 300 };
    const at = visibleSpot(board, view, size);
    expect(at.y + size.h / 2).toBeLessThanOrEqual(300);
    expect(at.y + size.h / 2).toBeGreaterThan(100);
  });

  it('keeps at least five per cent in from every edge of the board', () => {
    const view = { x: 0, y: 700, w: 390, h: 400 };
    const at = visibleSpot(board, view, size);
    expect(at.x).toBeGreaterThanOrEqual(0.05 * board.w);
    expect(at.y).toBeGreaterThanOrEqual(0.05 * board.h);
    expect(at.x + size.w).toBeLessThanOrEqual(0.95 * board.w);
    expect(at.y + size.h).toBeLessThanOrEqual(0.95 * board.h);
  });

  it('falls back to the middle of the board when the view shows none of it', () => {
    const at = visibleSpot(board, { x: 0, y: 2000, w: 390, h: 300 }, size);
    expect(at.y + size.h / 2).toBeCloseTo(board.h / 2, 0);
  });
});

describe('which board a new element goes on', () => {
  it('is the board with most of it in view, so a phone that shows the lower board puts it there', () => {
    const upper = { id: 'a', x: 0, y: 0, w: 390, h: 844 };
    const lower = { id: 'b', x: 0, y: 900, w: 390, h: 844 };
    expect(boardInView([upper, lower], { x: 0, y: 1000, w: 390, h: 500 })?.id).toBe('b');
    expect(boardInView([upper, lower], { x: 0, y: -50, w: 390, h: 300 })?.id).toBe('a');
  });

  it('is none when no board is in view', () => {
    expect(boardInView([{ id: 'a', x: 0, y: 0, w: 390, h: 844 }], { x: 5000, y: 5000, w: 100, h: 100 })).toBeNull();
  });
});

describe('a point a person clicks on a board', () => {
  it('becomes the top left of a new element, kept five per cent in from every edge', () => {
    const board = { x: 0, y: 0, w: 1920, h: 1080 };
    expect(placeAt(board, { x: 2, y: 3 }, { w: 300, h: 60 })).toEqual({ x: 96, y: 54 });
    expect(placeAt(board, { x: 1900, y: 1070 }, { w: 300, h: 60 })).toEqual({ x: 1920 - 96 - 300, y: 1080 - 54 - 60 });
    expect(placeAt(board, { x: 400, y: 300 }, { w: 300, h: 60 })).toEqual({ x: 400, y: 300 });
  });
});

describe('clearSpot', () => {
  const board = { w: 1920, h: 1080 };
  const size = { w: 768, h: 422 };
  const table = { x: 528, y: 410, w: 1034, h: 372 };
  const overlap = (p: { x: number; y: number }, t: { x: number; y: number; w: number; h: number }, s = size) => p.x < t.x + t.w && t.x < p.x + s.w && p.y < t.y + t.h && t.y < p.y + s.h;

  it('stays put when it covers nothing', () => {
    expect(clearSpot({ x: 100, y: 100 }, [{ x: 1000, y: 700, w: 50, h: 50 }], size, board)).toEqual({ x: 100, y: 100 });
  });

  it('goes to the nearest clear place on the board, off what is there', () => {
    const small = { w: 300, h: 160 };
    const spot = clearSpot({ x: 810, y: 460 }, [table], small, board);
    expect(overlap(spot, table, small)).toBe(false);
    expect(spot.x).toBeGreaterThanOrEqual(96);
    expect(spot.y + small.h).toBeLessThanOrEqual(1080 - 54);
  });

  it('does not land exactly on another when there is no clear place', () => {
    const at = { x: 576, y: 329 };
    const first = { ...at, ...size };
    const spot = clearSpot(at, [table, first], size, board);
    expect(spot).not.toEqual(at);
    expect(spot.x + size.w).toBeLessThanOrEqual(1920);
  });

  it('covers as little as it can when there is no clear place', () => {
    const spot = clearSpot({ x: 576, y: 329 }, [table], size, board);
    expect(spot).toEqual({ x: 576, y: 54 });
  });

  it('puts an element on a background, not beside it', () => {
    expect(clearSpot({ x: 576, y: 329 }, [{ x: 0, y: 0, w: 1920, h: 1080 }], size, board)).toEqual({ x: 576, y: 329 });
  });
});
