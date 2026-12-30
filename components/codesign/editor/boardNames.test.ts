import { describe, expect, it } from 'vitest';
import { boardNameRect, NAME_DROP } from './boardNames';

describe('boardNameRect', () => {
  it('puts the name just above the board, as wide as the board', () => {
    expect(boardNameRect({ x: 100, y: 200, w: 300, h: 150 })).toEqual({ x: 100, y: 200 - NAME_DROP, w: 300, h: 20 });
  });
});
