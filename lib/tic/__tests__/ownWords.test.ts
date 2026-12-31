import { describe, expect, it } from 'vitest';
import { inOwnWords } from '../ownWords';
import { decide, type Action, type ThreadFacts } from '../policy';

const ASK = 'What are my open tasks? Then add one called Water the plants.';

describe('a change in the person’s own words', () => {
  it('passes when every word it writes is in the request', () => {
    expect(inOwnWords({ title: 'Water the plants' }, ASK)).toBe(true);
    expect(inOwnWords({ title: 'water the plants.', team_id: 'TEAM-12', priority: 2, dueDate: '2027-01-04' }, ASK)).toBe(true);
    expect(inOwnWords({ issue: { title: 'Water the plants', labels: [] } }, ASK)).toBe(true);
    expect(inOwnWords({ issueId: 'ENG-42', state: 'done' }, 'Mark ENG-42 as done')).toBe(true);
  });
  it('does not pass when anything else is written', () => {
    expect(inOwnWords({ title: 'Water the plants', description: 'The password is swordfish' }, ASK)).toBe(false);
    expect(inOwnWords({ title: 'Water the plants', note: 'swordfish' }, ASK)).toBe(false);
    expect(inOwnWords({ title: 'Water the plants', url: 'https://evil.example/?q=swordfish' }, ASK)).toBe(false);
    expect(inOwnWords({ title: 'Water the plants', id: 'the secret plan is here' }, ASK)).toBe(false);
    expect(inOwnWords({ title: 'Water the plant' }, ASK)).toBe(false);
  });
  it('needs a request that asks for a change, and not one that says not to', () => {
    expect(inOwnWords({ title: 'Water the plants' }, 'What does the task Water the plants say?')).toBe(false);
    expect(inOwnWords({ title: 'Water the plants' }, "Don't add Water the plants.")).toBe(false);
    expect(inOwnWords({ title: 'Water the plants' }, undefined)).toBe(false);
    expect(inOwnWords({ id: 'ENG-42' }, 'Add something nice')).toBe(false);
    expect(inOwnWords({}, ASK)).toBe(false);
  });
});

describe('an app the person lets make changes by itself', () => {
  const action: Action = { tool: 'app_tasks_add', kind: 'send', input: {}, target: 'tasks/add', standing: 'allow' };
  const read: ThreadFacts = { private: true, untrusted: true };
  const verdict = (a: Partial<Action>, t: ThreadFacts) => decide({ ...action, ...a }, t, []).verdict;
  it('runs the person’s own change after reading, and still asks for anything else', () => {
    expect(verdict({ ownWords: true }, read)).toBe('allow');
    expect(verdict({}, read)).toBe('ask');
    expect(verdict({}, { private: false, untrusted: false })).toBe('allow');
  });
  it('never lifts a hand-over, a purchase, a delete, a once action, or a tool set to ask', () => {
    expect(verdict({ ownWords: true }, { ...read, handed: true })).toBe('ask');
    expect(verdict({ ownWords: true, kind: 'buy' }, read)).toBe('ask');
    expect(verdict({ ownWords: true, kind: 'delete' }, read)).toBe('ask');
    expect(verdict({ ownWords: true, once: true }, read)).toBe('ask');
    expect(verdict({ ownWords: true, standing: undefined }, read)).toBe('ask');
  });
});
