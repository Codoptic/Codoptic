import { describe, expect, it } from 'vitest';
import { createCodeSpaceProject, projectIdForRoot } from '@/lib/code-space/core';
import { lastConversationOf, rememberConversation, readLastConversations } from '@/lib/code-space/client/lastConversation';

function memoryStore(): Storage {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => { data.delete(key); },
    setItem: (key: string, value: string) => { data.set(key, value); },
  } as Storage;
}

const session = (id: string, projectId: string | null, updatedAt: number, archived = false) => ({ id, projectId, updatedAt, archived });

describe('the last conversation of a folder', () => {
  it('goes back to the conversation that was open in that folder', () => {
    const store = memoryStore();
    rememberConversation('project:a', 'old', store);
    rememberConversation('project:a', 'chosen', store);
    const sessions = [session('chosen', 'project:a', 1), session('newer', 'project:a', 9)];
    expect(lastConversationOf('project:a', sessions, store)).toBe('chosen');
  });

  it('falls back to the newest conversation in the folder when the remembered one has gone', () => {
    const store = memoryStore();
    rememberConversation('project:a', 'deleted', store);
    const sessions = [session('older', 'project:a', 1), session('newest', 'project:a', 5)];
    expect(lastConversationOf('project:a', sessions, store)).toBe('newest');
  });

  it('never returns a conversation from another folder or an archived one', () => {
    const store = memoryStore();
    rememberConversation('project:a', 'elsewhere', store);
    const sessions = [session('elsewhere', 'project:b', 9), session('hidden', 'project:a', 8, true), session('mine', 'project:a', 2)];
    expect(lastConversationOf('project:a', sessions, store)).toBe('mine');
  });

  it('gives nothing for a folder with no conversations, so the start screen shows', () => {
    expect(lastConversationOf('project:empty', [session('x', 'project:a', 1)], memoryStore())).toBeNull();
  });

  it('keeps working when there is no store at all', () => {
    expect(lastConversationOf('project:a', [session('x', 'project:a', 1)], undefined)).toBe('x');
    expect(readLastConversations(undefined)).toEqual({});
  });

  it('survives a corrupt stored value', () => {
    const store = memoryStore();
    store.setItem('codoptic:last-conversation', '{not json');
    expect(readLastConversations(store)).toEqual({});
  });

  it('uses the same project id as the project that opening the folder creates', () => {
    const project = createCodeSpaceProject({ name: 'demo', sourceType: 'local', rootPath: '/Users/me/Work/demo-app' });
    expect(project.id).toBe(projectIdForRoot('/Users/me/Work/demo-app'));
  });
});
