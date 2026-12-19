import { describe, expect, it } from 'vitest';
import { RUN_LIMIT_MESSAGE_PREFIX, isRunLimitMessage } from './runLimitMessage';

describe('isRunLimitMessage', () => {
  it('recognises the server refusal, including the full message text', () => {
    expect(isRunLimitMessage(`${RUN_LIMIT_MESSAGE_PREFIX} (4 of 4). Wait for one to finish.`)).toBe(true);
  });

  it('ignores unrelated messages', () => {
    expect(isRunLimitMessage('Approaching tool budget (3/5).')).toBe(false);
    expect(isRunLimitMessage('Run cancelled.')).toBe(false);
  });
});
