import { describe, expect, it } from 'vitest';
import { isQuestionMarkPress } from '../useShortcutSheet';

const press = (overrides: Partial<{ key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}, target: unknown = { tagName: 'DIV', isContentEditable: false }) => ({
  key: '?',
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  target,
  ...overrides,
});

describe('the shortcut sheet key', () => {
  it('opens on a plain question mark, from anywhere that is not a text box', () => {
    expect(isQuestionMarkPress(press())).toBe(true);
    expect(isQuestionMarkPress(press({}, { tagName: 'BUTTON', isContentEditable: false }))).toBe(true);
  });

  it('does not open while the person is typing a question mark', () => {
    expect(isQuestionMarkPress(press({}, { tagName: 'TEXTAREA', isContentEditable: false }))).toBe(false);
    expect(isQuestionMarkPress(press({}, { tagName: 'INPUT', isContentEditable: false }))).toBe(false);
    expect(isQuestionMarkPress(press({}, { tagName: 'DIV', isContentEditable: true }))).toBe(false);
  });

  it('ignores other keys and any key pressed with Command, Control or Option', () => {
    expect(isQuestionMarkPress(press({ key: '/' }))).toBe(false);
    expect(isQuestionMarkPress(press({ metaKey: true }))).toBe(false);
    expect(isQuestionMarkPress(press({ ctrlKey: true }))).toBe(false);
    expect(isQuestionMarkPress(press({ altKey: true }))).toBe(false);
  });
});
