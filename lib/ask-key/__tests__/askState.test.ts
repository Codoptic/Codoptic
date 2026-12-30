import { describe, expect, it } from 'vitest';
import { buildSend, initialState, orderFolders, readDraft, readRecentFolders, RECENT_FOLDERS_KEY, reduce, rememberDraft, rememberFolder, sentLink, sessionForSend, type AskState, writeRecentFolders } from '../askState';

describe('the ask page states', () => {
  it('starts idle on Tic, with nothing sent', () => {
    expect(initialState()).toEqual({ phase: 'idle', mode: 'tic', folder: null, draft: '', error: null, sent: null, conversation: null, followUp: false });
  });

  it('shows Codoptic is not running in plain words when the page cannot reach the app', () => {
    const s = reduce(initialState(), { type: 'failed', reason: 'offline' });
    expect(s.phase).toBe('offline');
    expect(s.error).toMatch(/Codoptic is not running/);
    expect(s.draft).toBe('');
  });

  it('keeps the draft when a send fails, so nothing typed is lost', () => {
    const typed: AskState = { ...initialState(), draft: 'Check the invoice' };
    const s = reduce(typed, { type: 'failed', reason: 'refused' });
    expect(s.phase).toBe('error');
    expect(s.draft).toBe('Check the invoice');
  });

  it('shows the reason Codoptic gave when it refuses a send', () => {
    expect(reduce({ ...initialState(), draft: 'x', phase: 'sending' }, { type: 'failed', reason: 'refused', message: 'Sign in again.' }).error).toBe('Sign in again.');
  });

  it('shows Sent with a link once a send is accepted, and clears the draft', () => {
    const s = reduce({ ...initialState(), phase: 'sending', draft: 'hi' }, { type: 'sent', link: '/tic' });
    expect(s).toMatchObject({ phase: 'sent', draft: '', sent: { link: '/tic' } });
  });

  it('does not allow a second send while one is going, and needs a folder for Code', () => {
    expect(reduce({ ...initialState(), phase: 'sending', draft: 'x' }, { type: 'send' }).phase).toBe('sending');
    expect(reduce({ ...initialState(), mode: 'code', draft: 'x' }, { type: 'send' }).phase).toBe('idle');
    expect(reduce({ ...initialState(), draft: '   ' }, { type: 'send' }).phase).toBe('idle');
  });
});

describe('the send path', () => {
  it('sends Tic words as the page says, with the Tic id and the text only', () => {
    expect(buildSend({ mode: 'tic', text: ' hello ', tic: 'tic_1' })).toEqual({
      url: '/api/tic', method: 'POST', body: { do: 'say', tic: 'tic_1', text: 'hello' },
    });
  });

  it('starts a Code run in the chosen folder and not in any other', () => {
    const send = buildSend({ mode: 'code', text: 'fix tests', folder: { id: 'p1', name: 'app', root: '/work/app' }, sessionId: 'sess_1' });
    // The same route the phone and the MCP use, so the run goes on after the box lets go and shows in Code Space.
    expect(send.url).toBe('/api/code-space/runs/start');
    expect(send.body).toEqual({ projectRoot: '/work/app', prompt: 'fix tests', mode: 'code', sessionId: 'sess_1' });
  });

  it('refuses a Code send with no folder, and a Tic send with no Tic id', () => {
    expect(() => buildSend({ mode: 'code', text: 'x', folder: null, sessionId: 's' })).toThrow(/folder/);
    expect(() => buildSend({ mode: 'tic', text: 'x', tic: '' })).toThrow(/Tic/);
  });
});

describe('the link after a send', () => {
  it('opens the very conversation a Code send went to, and the Tic that got the words', () => {
    expect(sentLink({ mode: 'code', sessionId: 'sess_1' })).toBe('/code-space?session=sess_1');
    expect(sentLink({ mode: 'tic', tic: 'tic_1' })).toBe('/tic?tic=tic_1');
    expect(sentLink({ mode: 'tic', tic: '' })).toBe('/tic');
  });
});

describe('one conversation per task', () => {
  const folder = { id: 'p1', name: 'app', root: '/work/app' };

  it('starts a new conversation for each new task, and joins the last one only after Follow up', () => {
    let s: AskState = { ...initialState(), mode: 'code', folder, draft: 'first task' };
    expect(sessionForSend(s, 'new_a')).toBe('new_a');
    s = reduce(s, { type: 'send' });
    s = reduce(s, { type: 'sent', link: '/code-space?session=new_a', conversation: 'new_a' });
    s = reduce(s, { type: 'edit', text: 'an unrelated task' });
    expect(sessionForSend(s, 'new_b')).toBe('new_b');
    s = reduce(s, { type: 'follow', on: true });
    expect(s.followUp).toBe(true);
    expect(sessionForSend(s, 'new_c')).toBe('new_a');
    s = reduce(s, { type: 'sent', link: '/code-space?session=new_a', conversation: 'new_a' });
    expect(s.followUp).toBe(false);
    expect(sessionForSend(s, 'new_d')).toBe('new_d');
  });

  it('offers no Follow up until a Code send has gone', () => {
    expect(reduce(initialState(), { type: 'follow', on: true }).followUp).toBe(false);
  });
});

describe('the draft', () => {
  const memory = () => {
    const items = new Map<string, string>();
    return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value), removeItem: (key: string) => void items.delete(key) };
  };

  it('stays when the mode changes, and when a Code send is refused for want of a folder', () => {
    const typed: AskState = { ...initialState(), draft: 'keep this' };
    expect(reduce(typed, { type: 'mode', mode: 'code' }).draft).toBe('keep this');
    expect(reduce({ ...typed, mode: 'code' }, { type: 'send' }).draft).toBe('keep this');
  });

  it('is kept in the page store, so a hidden and shown box, or a reload, brings it back', () => {
    const store = memory();
    expect(readDraft(store)).toBe('');
    rememberDraft(store, 'half a sentence');
    expect(readDraft(store)).toBe('half a sentence');
    rememberDraft(store, '');
    expect(readDraft(store)).toBe('');
  });
});

describe('the folder choice', () => {
  it('remembers the folder used last, most recent first, without repeats and up to eight', () => {
    expect(rememberFolder(['a', 'b'], 'c')).toEqual(['c', 'a', 'b']);
    expect(rememberFolder(['a', 'b'], 'b')).toEqual(['b', 'a']);
    expect(rememberFolder(['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'], 'new')).toHaveLength(8);
  });

  it('lists the remembered folders first, in that order, then the rest as they were', () => {
    const projects = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(orderFolders(projects, ['c', 'a']).map((item) => item.id)).toEqual(['c', 'a', 'b']);
    expect(orderFolders(projects, ['gone']).map((item) => item.id)).toEqual(['a', 'b', 'c']);
  });

  it('is kept in the page store and read back as a list of ids', () => {
    const items = new Map<string, string>();
    const store = { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) };
    expect(readRecentFolders(store)).toEqual([]);
    writeRecentFolders(store, ['c', 'a']);
    expect(readRecentFolders(store)).toEqual(['c', 'a']);
    items.set(RECENT_FOLDERS_KEY, '{not a list');
    expect(readRecentFolders(store)).toEqual([]);
  });
});
