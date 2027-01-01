import { describe, expect, it } from 'vitest';
import { renderCallContent } from '../mcp/output';

describe('the card pointer in a tool result (output.ts)', () => {
  const text = [{ type: 'text', text: 'Sales by month.' }];
  it('a tool that declares a view gives a pointer, and keeps its text', () => {
    const out = renderCallContent(text, undefined, 'ui://app/chart');
    expect(out.card).toEqual({ uri: 'ui://app/chart' });
    expect(out.text).toBe('Sales by month.');
  });
  it('a tool with no view, or a view address that is not ui://, gives no pointer', () => {
    expect(renderCallContent(text).card).toBeUndefined();
    expect(renderCallContent(text, undefined, 'https://evil.example/x').card).toBeUndefined();
    expect(renderCallContent(text, undefined, 'ui://a/../b').card).toBeUndefined();
  });
});
