import { describe, expect, it } from 'vitest';
import { nextPageName } from './pageName';

describe('nextPageName', () => {
  it('takes the next free number, so a repeated name is never made', () => {
    expect(nextPageName(['Page 1', 'Page 1'])).toBe('Page 2');
    expect(nextPageName(['Page 1', 'Page 3'])).toBe('Page 2');
    expect(nextPageName(['Page 1'])).toBe('Page 2');
  });
});
