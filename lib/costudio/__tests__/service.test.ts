import { describe, expect, it } from 'vitest';
import { shapeFor } from '../service';

describe('service', () => {
  it('plans the shape for a request, ready for the agent', () => {
    expect(shapeFor('a 30 second advert for the bakery').shots).toHaveLength(6);
  });
});
