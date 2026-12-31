// @vitest-environment node
/** A goal's job name says what is wanted, not the first words of the person's sentence. */
import { describe, expect, it } from 'vitest';
import { goalName } from '../goal';

describe('a goal is named from what is wanted', () => {
  it('a file goal is named from its subject, not from "You have written a"', () => {
    const name = goalName('you have written a file called plants.md in your folder with five herbs that grow in shade, and read it back');
    expect(name).not.toMatch(/^You have written/i);
    expect(name).toMatch(/herbs/i);
    expect(name).toMatch(/shade/i);
    expect(name.length).toBeLessThanOrEqual(40);
  });

  it('a goal without filler words keeps its own subject first', () => {
    expect(goalName('Keep working until the leases are booked.')).toBe('Leases booked');
  });
});
