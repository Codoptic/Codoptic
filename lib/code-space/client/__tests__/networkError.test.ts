import { describe, expect, it } from 'vitest';
import { describeNetworkError } from '../networkError';

// QA pass 3 QA-08: with the network down the panel showed a raw "Failed to fetch" under Active runs.

describe('describeNetworkError', () => {
  it.each(['Failed to fetch', 'NetworkError when attempting to fetch resource.', 'Load failed', 'fetch failed', 'The network connection was lost.', 'Network request failed'])('turns the browser\'s "%s" into a sentence a person can use', (raw) => {
    const text = describeNetworkError(new TypeError(raw));
    expect(text).toMatch(/connection/i);
    expect(text).toMatch(/try again|retry|reconnect/i);
    expect(text).not.toContain(raw);
  });

  it('keeps the server\'s own message and any other error as it is', () => {
    expect(describeNetworkError(new Error('The run is not active.'))).toBe('The run is not active.');
    expect(describeNetworkError('plain text')).toBe('plain text');
  });

  it('does not rewrite an abort or a timeout, which have their own wording', () => {
    expect(describeNetworkError(new DOMException('The operation was aborted.', 'AbortError'))).toBe('The operation was aborted.');
  });
});
