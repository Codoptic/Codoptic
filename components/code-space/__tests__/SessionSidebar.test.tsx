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
  const on = Object.fromEntries(['onSelectProject', 'onOpenFolder', 'onCloneRepository', 'onFreshStart', 'onRenameProject', 'onRemoveProject', 'onNewSession', 'onSelectSession', 'onOpenState', 'onRenameSession', 'onChangeSession', 'onDeleteSession', 'onRenameState', 'onRemoveStates', 'onRenameFolder', 'onClose'].map((name) => [name, vi.fn()])) as unknown as Record<string, ReturnType<typeof vi.fn>>;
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
