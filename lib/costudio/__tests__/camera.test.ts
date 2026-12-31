import { describe, expect, it } from 'vitest';
import { PAN_ZOOM, ZOOM_RANGE, cameraStyle, ease, focusOf } from '../camera';
import type { Project, Shot } from '../types';

describe('camera rules shared by the film and the player', () => {
  it('eases slowly at both ends of a move', () => {
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    expect(ease(0.5)).toBeCloseTo(0.5, 9);
    expect(ease(0.1)).toBeLessThan(0.1);
  });

  it('zooms by the same amount the export zooms', () => {
    expect(ZOOM_RANGE).toBe(0.2);
    expect(PAN_ZOOM).toBe(1.2);
    expect(cameraStyle('push_in', 1)).toEqual({ transform: 'scale(1.2)', origin: 'center' });
    expect(cameraStyle('pull_out', 0)).toEqual({ transform: 'scale(1.2)', origin: 'center' });
    expect(cameraStyle('hold', 0.4)).toEqual({ transform: 'none', origin: 'center' });
    expect(cameraStyle('tilt_up', 0, { x: 0.5, y: 0.33 }).transform).toBe('translate3d(-10%, -20%, 0) scale(1.2)');
  });

  it('keeps a person in the upper third of the picture, and anything else in the middle', () => {
    const project = { references: [{ id: 'cat', kind: 'person' }, { id: 'lamp', kind: 'product' }] } as unknown as Project;
    expect(focusOf(project, { references: ['cat'] } as unknown as Shot)).toEqual({ x: 0.5, y: 0.33 });
    expect(focusOf(project, { references: ['lamp'] } as unknown as Shot)).toEqual({ x: 0.5, y: 0.5 });
  });
});
