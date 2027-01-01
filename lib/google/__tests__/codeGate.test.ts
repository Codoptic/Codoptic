/**
 * A1: Code's Google tools have their own rule at every level. Reading does not ask; a send, a delete, a purchase or an invitation
 * asks every time, also at full access; the card shows the whole text. These tests run the gate the executor uses.
 */
import { describe, expect, it } from 'vitest';
import { AppRun } from '../../code-space/runtime/mcp/appRun';
import { GOOGLE_BUILTIN_NAME } from '../codeSpec';

const run = new AppRun(new Map(), [], () => new Set());
const name = (tool: string) => `mcp__${GOOGLE_BUILTIN_NAME}__${tool}`;
const mail = { to: ['pat@example.com'], subject: 'Lunch', body: 'Noon at the cafe.' };

describe('Code’s Google tools ask by kind, not by the run’s level', () => {
  it('a send asks every time at full access, and the card holds recipients, subject and the whole body', () => {
    const gate = run.gateFor(name('gmail_send'), 'full_access_local', false, mail);
    expect(gate.action).toBe('ask_every_time');
    expect(gate.reason).toContain('pat@example.com');
    expect(gate.reason).toContain('Lunch');
    expect(gate.reason).toContain('Noon at the cafe.');
  });

  it('a send asks every time at every other level too', () => {
    for (const level of ['suggest_only', 'approval_required', 'auto_safe_tools'] as const) {
      expect(run.gateFor(name('gmail_send'), level, false, mail).action).toBe('ask_every_time');
    }
  });

  it('reading what the person switched on does not ask', () => {
    const events = { from: '2027-01-01T00:00:00+11:00', to: '2027-01-02T00:00:00+11:00' };
    expect(run.gateFor(name('gcal_events'), 'full_access_local', false, events).action).toBe('run');
    expect(run.gateFor(name('gcal_events'), 'suggest_only', false, events).action).toBe('run');
  });

  it('a calendar event with guests asks every time; one without guests runs at full access', () => {
    const guests = { title: 'Review', start: '2027-01-05T10:00:00+11:00', end: '2027-01-05T11:00:00+11:00', invitees: ['pat@example.com'] };
    const alone = { ...guests, invitees: undefined };
    expect(run.gateFor(name('gcal_add'), 'full_access_local', false, guests).action).toBe('ask_every_time');
    expect(run.gateFor(name('gcal_add'), 'full_access_local', false, alone).action).toBe('run');
  });

  it('a delete asks every time at full access', () => {
    expect(run.gateFor(name('gcal_delete'), 'full_access_local', false, { id: 'evt1' }).action).toBe('ask_every_time');
  });

  it('a draft is made without asking at full access, and asks at suggest-only', () => {
    const draft = { to: ['pat@example.com'], subject: 'Hi', body: 'Draft text' };
    expect(run.gateFor(name('gmail_draft'), 'full_access_local', false, draft).action).toBe('run');
    expect(run.gateFor(name('gmail_draft'), 'suggest_only', false, draft).action).toBe('ask');
  });

  it('a write is refused in Plan and Ask modes, and a send is refused there too', () => {
    expect(run.gateFor(name('gmail_send'), 'full_access_local', true, mail).action).toBe('refuse');
    expect(run.gateFor(name('gmail_draft'), 'full_access_local', true, { to: ['a@example.com'], subject: 'x', body: 'y' }).action).toBe('refuse');
  });

  it('a tool the server does not have asks first, at full access', () => {
    expect(run.gateFor(name('no_such_tool'), 'full_access_local', false, {}).action).toBe('ask_every_time');
  });

  it('a call with bad input still asks when it is a send', () => {
    expect(run.gateFor(name('gmail_send'), 'full_access_local', false, { to: 'not a list' }).action).toBe('ask_every_time');
  });
});
