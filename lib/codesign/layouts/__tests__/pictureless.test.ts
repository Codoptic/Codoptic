import { describe, expect, it } from 'vitest';
import { checkPlan } from '../../agent/plan';
import { layoutWithoutPicture, pictureAvailable, standInsAreSound, STAND_IN_FOR } from '../pictureless';
import { findLayout } from '../catalogue';

describe('a picture layout with no picture is not used', () => {
  it('a poster that names a picture layout gets the drawing layout when no picture exists', () => {
    expect(layoutWithoutPicture('poster-picture', false)).toEqual({ id: 'poster-drawing', from: 'poster-picture' });
    expect(layoutWithoutPicture('poster-arch', false).id).toBe('poster-drawing');
  });

  it('a social picture gets a type layout when no picture exists', () => {
    expect(layoutWithoutPicture('social-picture', false)).toEqual({ id: 'social-announce', from: 'social-picture' });
  });

  it('keeps the layout when a picture exists, and a layout that draws no stand-in is never changed', () => {
    expect(layoutWithoutPicture('poster-picture', true)).toEqual({ id: 'poster-picture' });
    expect(layoutWithoutPicture('poster-drawing', false)).toEqual({ id: 'poster-drawing' });
  });

  it('every stand-in and its replacement exist, in the same family and sizes', () => {
    expect(standInsAreSound()).toBe(true);
    for (const from of Object.keys(STAND_IN_FOR)) expect(findLayout(from)?.slots.some((s) => s.kind === 'picture')).toBe(true);
  });

  it('a picture is available when the design holds one or one can be made', () => {
    expect(pictureAvailable({}, false)).toBe(false);
    expect(pictureAvailable({ a1: {} }, false)).toBe(true);
    expect(pictureAvailable({}, true)).toBe(true);
  });

  it('a plan for a jazz night poster with no picture gets the drawing and says why', () => {
    const check = checkPlan({ kind: 'poster', title: 'Riverside Jazz Night', boards: [{ name: 'Poster', purpose: 'Jazz night on Friday 12 June', layout: 'poster-picture' }] }, { hasPicture: false });
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.plan.boards[0]?.layout).toBe('poster-drawing');
    expect(check.notes.join(' ')).toContain('poster-picture needs a picture');
  });

  it('a social plan with no picture uses a type layout, and keeps the picture layout when one exists', () => {
    const plan = { kind: 'social', title: 'Ember Roast', boards: [{ name: 'Instagram', purpose: 'Winter blend', layout: 'social-picture' }] };
    const without = checkPlan(plan, { hasPicture: false });
    expect(without.ok && without.plan.boards[0]?.layout).toBe('social-announce');
    const withPicture = checkPlan(plan, { hasPicture: true });
    expect(withPicture.ok && withPicture.plan.boards[0]?.layout).toBe('social-picture');
  });
});
