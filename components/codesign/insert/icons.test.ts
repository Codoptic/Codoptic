import { describe, expect, it } from 'vitest';
import { filterIcons, iconElement, iconNames } from './icons';

describe('iconNames', () => {
  it('lists every icon the layouts already draw, once each, in alphabetical order', () => {
    const names = iconNames();
    expect(names).toContain('star');
    expect(names).toContain('user');
    expect(new Set(names).size).toBe(names.length);
    expect([...names].sort()).toEqual(names);
  });
});

describe('filterIcons', () => {
  it('keeps the icons whose name contains the words typed, ignoring case', () => {
    expect(filterIcons('LOCK')).toEqual(['clock', 'lock']);
    expect(filterIcons('  ')).toEqual(iconNames());
  });

  it('is empty when nothing matches', () => {
    expect(filterIcons('zzzz')).toEqual([]);
  });
});

describe('iconElement', () => {
  it('is an icon in the design accent colour, placed absolutely at the point given', () => {
    const el = iconElement('ic1', 'star', { x: 12, y: 8 });
    expect(el).toMatchObject({ id: 'ic1', tag: 'svg', attrs: { viewBox: '0 0 24 24' } });
    expect(el.style).toMatchObject({ position: 'absolute', left: '12px', top: '8px', width: '48px', height: '48px' });
    expect(el.children.length).toBeGreaterThan(0);
    expect(el.children[0]).toMatchObject({ style: { stroke: 'var(--colour-accent)' } });
  });
});
