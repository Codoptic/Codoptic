import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { ConversationState } from '@/lib/code-space/client/conversationStates';
import type { CodeSpaceProject } from '@/lib/code-space/core';
import { findExplorerNodeButton } from '../CodeSpaceWorkspaceEnhancements';
import { SessionSidebar, type SessionSidebarProps } from '../SessionSidebar';
import { createSession } from '../workspace/helpers';

let root: Root | undefined;
const cleanup = () => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
};
afterEach(cleanup);
const one = (selector: string, text = ''): HTMLButtonElement => {
  const found = [...document.querySelectorAll<HTMLButtonElement>(selector)].find((element) => element.textContent?.startsWith(text));
  if (!found) throw new Error(`No ${selector} "${text}"`);
  return found;
};
const click = (element: HTMLElement) => act(() => element.click());
const rightClick = (title: string) => act(() => void one(`button[title="${title}"]`).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
const project = { id: 'p', name: 'dls', rootPath: '/work/dls', updatedAt: 1 } as CodeSpaceProject;
const mine = { ...createSession('p', 'src/index.ts'), id: 'mine' };
const far: ConversationState = { sessionId: 'far', runId: 'r', projectRoot: '/gone/e2e', projectName: 'e2e', title: 'From the phone', request: 'x', mode: 'code', state: 'done', startedAt: 1, updatedAt: 2 };

function show(change: Partial<SessionSidebarProps> = {}) {
  const on = Object.fromEntries(['onSelectProject', 'onOpenFolder', 'onCloneRepository', 'onFreshStart', 'onRenameProject', 'onRemoveProject', 'onNewSession', 'onSelectSession', 'onOpenState', 'onRenameSession', 'onFinishRename', 'onChangeSession', 'onDeleteSession', 'onMarkState', 'onRenameState', 'onRemoveStates', 'onRenameFolder', 'onForkSession', 'onMoveConversation', 'onClose'].map((name) => [name, vi.fn()])) as unknown as Record<string, ReturnType<typeof vi.fn>>;
  root = createRoot(document.body.appendChild(document.createElement('div')));
  act(() => root!.render(createElement(SessionSidebar, { ...(on as unknown as SessionSidebarProps), width: 300, projects: [project], activeProject: project, sessions: [mine], states: [far], activeSessionId: 'mine', runningSessionIds: new Set<string>(), ...change })));
  return on;
}
const choose = (row: string, item: string) => {
  rightClick(row);
  click(one('[role="menuitem"]', item));
};

it('is never taken for the file tree, whose menu deletes files', () => {
  show();
  for (const button of document.querySelectorAll('button')) expect(findExplorerNodeButton(button)).toBeNull();
});

it('renames and deletes a conversation from a right-click', () => {
  const on = show();
  choose('src/index.ts', 'Rename');
  expect(on.onRenameSession).toHaveBeenCalledWith(mine);
  choose('src/index.ts', 'Delete');
  click(one('[role="dialog"] button', 'Delete conversation'));
  expect(on.onDeleteSession).toHaveBeenCalledWith(mine);
});

it('does the same for a conversation this page never opened, and for its folder', () => {
  const on = show();
  choose('From the phone', 'Rename');
  expect(on.onRenameState).toHaveBeenCalledWith(far);
  choose('From the phone', 'Delete');
  click(one('[role="dialog"] button', 'Delete conversation'));
  expect(on.onRemoveStates).toHaveBeenLastCalledWith(['far']);
  choose('/gone/e2e', 'Rename');
  expect(on.onRenameFolder).toHaveBeenCalledWith('/gone/e2e', 'e2e');
  choose('/gone/e2e', 'Remove');
  click(one('[role="dialog"] button', 'Remove'));
  expect(on.onRemoveStates).toHaveBeenLastCalledWith(['far']);
});

it('renames and removes a project, but not while a run works in it', () => {
  const on = show();
  choose('/work/dls', 'Rename');
  choose('/work/dls', 'Remove');
  expect(on.onRenameProject).toHaveBeenCalledWith(project);
  expect(on.onRemoveProject).toHaveBeenCalledWith(project);
  cleanup();
  show({ runningSessionIds: new Set(['mine']) });
  rightClick('/work/dls');
  expect(one('[role="menuitem"]', 'Rename').disabled).toBe(true);
});

const key = (name: string) => act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })));
const other = { id: 'q', name: 'writer', rootPath: '/work/writer', updatedAt: 1 } as CodeSpaceProject;

it('pins, forks, renames and archives by key while the menu is open', () => {
  const on = show({ projects: [project, other] });
  rightClick('src/index.ts');
  expect(one('[role="menuitem"]', 'Pin').textContent).toBe('PinP');
  key('p');
  expect(on.onChangeSession).toHaveBeenLastCalledWith(mine, { pinned: true });
  rightClick('src/index.ts');
  key('f');
  expect(on.onForkSession).toHaveBeenCalledWith(mine);
  rightClick('src/index.ts');
  key('r');
  expect(on.onRenameSession).toHaveBeenCalledWith(mine);
  rightClick('src/index.ts');
  key('a');
  expect(on.onChangeSession).toHaveBeenLastCalledWith(mine, { archived: true, pinned: false });
  rightClick('src/index.ts');
  key('Backspace');
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Delete');
  expect(on.onDeleteSession).not.toHaveBeenCalled();
});

it('moves a conversation to another project, one never opened here too, but not while it works', () => {
  const on = show({ projects: [project, other] });
  choose('src/index.ts', 'Move');
  expect([...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)).toEqual(['Move', 'writer']);
  click(one('[role="menuitem"]', 'writer'));
  expect(on.onMoveConversation).toHaveBeenLastCalledWith('mine', other);
  choose('From the phone', 'Move');
  click(one('[role="menuitem"]', 'writer'));
  expect(on.onMoveConversation).toHaveBeenLastCalledWith('far', other);
  cleanup();
  show({ projects: [project, other], runningSessionIds: new Set(['mine']) });
  rightClick('src/index.ts');
  expect(one('[role="menuitem"]', 'Move').disabled).toBe(true);
});

it('marks a conversation as unread, and as read again', () => {
  const read = { ...mine, id: 'read', title: 'Read one', messages: [{ id: 'm', role: 'user' as const, content: 'x', createdAt: 1 }], seenAt: Date.now() + 1_000 };
  const on = show({ sessions: [mine, read] });
  choose('Read one', 'Mark as unread');
  expect(on.onChangeSession).toHaveBeenLastCalledWith(read, { seenAt: 0 });
  cleanup();
  const again = show({ sessions: [mine, { ...read, seenAt: 0 }] });
  choose('Read one', 'Mark as read');
  expect(again.onChangeSession!.mock.lastCall?.[1].seenAt).toBeGreaterThan(0);
});

it('shows the branch of a conversation that works in its own copy, as a named icon, and none for the others', () => {
  show({ sessions: [{ ...mine, copyBranch: 'codoptic/session-mine-1a2b3c4d' }] });
  const icon = document.querySelector<HTMLElement>('[role="img"][aria-label^="Works in its own copy"]');
  expect(icon?.getAttribute('aria-label')).toBe('Works in its own copy, on branch codoptic/session-mine-1a2b3c4d');
  expect(icon?.getAttribute('title')).toBe('Own copy on branch codoptic/session-mine-1a2b3c4d');
  cleanup();
  show({ sessions: [mine] });
  expect(document.querySelector('[role="img"][aria-label^="Works in its own copy"]')).toBeNull();
});

it('renames a conversation on its row by double-click or F2, with no dialog', () => {
  const on = show();
  const row = one('button[title="' + mine.title + '"]');
  act(() => row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
  expect(on.onRenameSession).toHaveBeenCalledWith(mine);
  act(() => row.closest('li')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true })));
  expect(on.onRenameSession).toHaveBeenCalledTimes(2);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it('shows the name field in place of the row while it is being renamed', () => {
  const on = show({ renamingId: mine.id });
  const field = document.querySelector<HTMLInputElement>('input[aria-label="Conversation name"]');
  expect(field?.value).toBe(mine.title);
  act(() => field!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  expect(on.onFinishRename).toHaveBeenCalledWith(mine, mine.title);
});

it('drags a conversation row with its id, on the desktop only', () => {
  show({ onOpenBeside: vi.fn() });
  const row = one('button[title="src/index.ts"]').closest('li')!;
  expect(row.getAttribute('draggable')).toBe('true');
  const setData = vi.fn();
  const event = new Event('dragstart', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: { setData, effectAllowed: '' } });
  act(() => row.dispatchEvent(event));
  expect(setData).toHaveBeenCalledWith('application/x-codoptic-session', 'mine');
  cleanup();
  show();
  expect(one('button[title="src/index.ts"]').closest('li')!.getAttribute('draggable')).toBe('false');
});

it('offers Open beside in the row menu, which opens the conversation beside the one in view', () => {
  const openBeside = vi.fn();
  show({ onOpenBeside: openBeside });
  choose('src/index.ts', 'Open beside');
  expect(openBeside).toHaveBeenCalledWith(mine);
});
