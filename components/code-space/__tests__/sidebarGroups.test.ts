import { describe, expect, it } from 'vitest';
import type { ConversationState } from '@/lib/code-space/client/conversationStates';
import type { CodeSpaceAgentSession, CodeSpaceProject } from '@/lib/code-space/core';
import { createSession } from '../workspace/helpers';
import { groupConversations, markOf } from '../sidebarGroups';

const project = (id: string, rootPath: string) => ({ id, name: id, rootPath, updatedAt: 1 }) as CodeSpaceProject;
const session = (id: string, projectId: string | null, change: Partial<CodeSpaceAgentSession> = {}): CodeSpaceAgentSession => ({ ...createSession(projectId, id), id, updatedAt: 10, ...change });
const state = (sessionId: string, change: Partial<ConversationState> = {}): ConversationState => ({
  sessionId, runId: `run-${sessionId}`, projectRoot: '/a', projectName: 'a', title: sessionId, request: 'do it', mode: 'code', state: 'done', startedAt: 1, updatedAt: 20, ...change,
});
const projects = [project('a', '/a'), project('b', '/b')];
const ids = (rows: Array<{ id: string }>) => rows.map((row) => row.id);

describe('groupConversations', () => {
  it('puts each conversation under its project, the project used last first', () => {
    const { groups } = groupConversations({ projects, sessions: [session('one', 'a'), session('two', 'b', { updatedAt: 99 }), session('loose', null)], states: [], filter: '' });
    expect(groups.map((group) => [group.name, ids(group.rows)])).toEqual([['b', ['two']], ['a', ['one']], ['No project', ['loose']]]);
  });

  it('shows a run started elsewhere under its project, once, and one from an unknown folder in its own group', () => {
    const { groups } = groupConversations({ projects, sessions: [session('one', 'a')], states: [state('one'), state('phone'), state('far', { projectRoot: '/z', projectName: 'z' })], filter: '' });
    expect(ids(groups.find((group) => group.key === 'a')!.rows).sort()).toEqual(['one', 'phone']);
    expect(groups.find((group) => group.root === '/z')?.rows).toHaveLength(1);
  });

  it('keeps pinned and archived conversations out of their project', () => {
    const result = groupConversations({ projects, sessions: [session('pin', 'a', { pinned: true }), session('old', 'a', { archived: true, pinned: true })], states: [], filter: '' });
    expect([ids(result.pinned), ids(result.archived), result.groups.flatMap((group) => group.rows)]).toEqual([['pin'], ['old'], []]);
  });

  it('finds a conversation by something the person said, and hides empty projects while searching', () => {
    const said = session('one', 'a', { messages: [{ id: 'm', role: 'user', content: 'Fix the Login page', createdAt: 1 }] });
    const { groups } = groupConversations({ projects, sessions: [said, session('two', 'b')], states: [], filter: 'login' });
    expect(groups.map((group) => ids(group.rows))).toEqual([['one']]);
  });
});

describe('markOf', () => {
  const row = (change: Partial<CodeSpaceAgentSession>, live?: ConversationState) => ({ id: 's', title: 's', updatedAt: 50, pinned: false, archived: false, session: session('s', 'a', change), state: live });
  const said = [{ id: 'm', role: 'user' as const, content: 'x', createdAt: 1 }];

  it('says what needs the person before anything else', () => {
    expect(markOf(row({ status: 'blocked' }), true, false).mark).toBe('needs');
    expect(markOf(row({}, state('s', { state: 'waiting' })), true, false).mark).toBe('needs');
  });
  it('tells working, asleep and failed apart', () => {
    expect(markOf(row({}), true, false).mark).toBe('working');
    expect(markOf(row({}, state('s', { state: 'asleep' })), false, false).mark).toBe('asleep');
    expect(markOf(row({ runtimeStatus: 'failed' }), false, false).mark).toBe('failed');
  });
  it('marks new activity as unread only when it is not the open conversation', () => {
    expect(markOf(row({ messages: said, seenAt: 10 }), false, false).mark).toBe('unread');
    expect(markOf(row({ messages: said, seenAt: 10 }), false, true).mark).toBe('none');
    expect(markOf(row({ messages: said, seenAt: 60 }), false, false).mark).toBe('none');
  });
});
