import { describe, expect, it } from 'vitest';
import { startPanel } from './panelStart';

describe('startPanel', () => {
  it('opens the chat at 1200 px and wider, unless the person closed it last time', () => {
    expect(startPanel(1200, null)).toBe('chat');
    expect(startPanel(1440, 'open')).toBe('chat');
    expect(startPanel(1440, 'closed')).toBeNull();
  });

  it('keeps the panel closed between 768 and 1199 px, and on a phone', () => {
    expect(startPanel(1199, null)).toBeNull();
    expect(startPanel(1024, 'open')).toBeNull();
    expect(startPanel(768, null)).toBeNull();
    expect(startPanel(390, null)).toBeNull();
  });
});
