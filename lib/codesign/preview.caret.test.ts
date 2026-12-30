import { describe, expect, it } from 'vitest';
import { checkFrameMessage, checkHostMessage } from './preview';

describe('caret messages', () => {
  it('accepts a request for the caret at a point of an element', () => {
    expect(checkHostMessage({ v: 1, type: 'caret', seq: 4, id: 'title', x: 10, y: 20 })).toBeTruthy();
    expect(checkHostMessage({ v: 1, type: 'caret', seq: 4, id: 'Not valid!', x: 10, y: 20 })).toBeNull();
    expect(checkHostMessage({ v: 1, type: 'caret', seq: 4, id: 'title', x: 10, y: 20, extra: 1 })).toBeNull();
  });

  it('accepts the answer as a character offset, or nothing when the point is not in the element', () => {
    expect(checkFrameMessage({ v: 1, type: 'at', seq: 4, offset: 3 })).toEqual({ v: 1, type: 'at', seq: 4, offset: 3 });
    expect(checkFrameMessage({ v: 1, type: 'at', seq: 4, offset: null })).toEqual({ v: 1, type: 'at', seq: 4, offset: null });
    expect(checkFrameMessage({ v: 1, type: 'at', seq: 4, offset: -1 })).toBeNull();
    expect(checkFrameMessage({ v: 1, type: 'at', seq: 4, offset: 1.5 })).toBeNull();
    expect(checkFrameMessage({ v: 1, type: 'at', seq: 4, offset: '3' })).toBeNull();
  });
});
