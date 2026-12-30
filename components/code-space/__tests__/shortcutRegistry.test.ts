import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { matchesShortcut, SHORTCUTS, type ShortcutId } from '@/lib/code-space/client/shortcuts';

const root = path.resolve(__dirname, '../../../');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const press = (overrides: Partial<{ key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({
  key: '', code: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...overrides,
});

describe('the one list of shortcuts', () => {
  it('matches the key a shortcut is listed with, and no other', () => {
    expect(matchesShortcut('toggle-conversations', press({ key: 'b', metaKey: true }))).toBe(true);
    expect(matchesShortcut('toggle-conversations', press({ key: 'b', ctrlKey: true }))).toBe(true);
    expect(matchesShortcut('toggle-conversations', press({ key: 'b' }))).toBe(false);
    expect(matchesShortcut('toggle-tasks', press({ key: 't', metaKey: true }))).toBe(false);
    expect(matchesShortcut('toggle-tasks', press({ key: 't', ctrlKey: true }))).toBe(true);
    expect(matchesShortcut('background-command', press({ key: 'b', ctrlKey: true, metaKey: true }))).toBe(false);
    expect(matchesShortcut('voice', press({ key: '√', code: 'KeyV', altKey: true }))).toBe(true);
    expect(matchesShortcut('close-overlays', press({ key: 'Escape' }))).toBe(true);
    expect(matchesShortcut('close-overlays', press({ key: 'Escape', metaKey: true }))).toBe(false);
  });

  it('has an id for every entry, and no two entries share one', () => {
    const ids = SHORTCUTS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('gives every listed shortcut a handler in the file it names, unless it only describes a key', () => {
    for (const item of SHORTCUTS) {
      if (item.info) continue;
      expect(item.handler, `${item.id} has no handler file`).toBeTruthy();
      expect(read(item.handler!), `${item.id} is listed but ${item.handler} has no handler for it`).toContain(`matchesShortcut('${item.id}'`);
    }
  });

  it('has a listed line for every handler that uses the list', () => {
    const known = new Set(SHORTCUTS.map((item) => item.id));
    const files = ['components/code-space/CodeSpaceWorkspace.tsx', 'components/code-space/AgentPanel.tsx', 'components/code-space/SideQuestionPanel.tsx', 'components/code-space/useShortcutSheet.ts', 'components/command-palette/CommandPaletteProvider.tsx'];
    for (const file of files) {
      for (const [, id] of read(file).matchAll(/matchesShortcut\('([a-z-]+)'/g)) {
        expect(known.has(id as ShortcutId), `${file} handles "${id}" but the list has no line for it`).toBe(true);
      }
    }
  });

  it('fails on a raw key check in the workspace that is not on the list', () => {
    // A key check on the workspace or the agent panel must go through the list, or say why it is local to one widget.
    for (const file of ['components/code-space/CodeSpaceWorkspace.tsx', 'components/code-space/AgentPanel.tsx']) {
      const lines = read(file).split('\n');
      lines.forEach((line, index) => {
        if (!/(event|e)\.(key|code)\b/.test(line) || !/===|toLowerCase\(\) ===|!==/.test(line)) return;
        const exempt = /shortcut-exempt/.test(line) || /shortcut-exempt/.test(lines[index - 1] ?? '');
        expect(line.includes('matchesShortcut(') || exempt, `${file}:${index + 1} checks a key outside the list: ${line.trim()}`).toBe(true);
      });
    }
  });

  it('shows the sheet from the same list', async () => {
    const dialog = read('components/code-space/CommandDialogs.tsx');
    expect(dialog).toContain('SHORTCUTS.map');
    expect(dialog).not.toMatch(/KEYBINDINGS:\s*ReadonlyArray<\{ keys: string; does: string \}> = \[/);
  });
});
