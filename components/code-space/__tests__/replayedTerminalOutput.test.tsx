import { describe, expect, it } from 'vitest';
import { handleAgentEvent, normalizeStreamPayload } from '../workspace/agentEvents';
import { makeEnv } from './support/runStreamEnv';

// A page that reloads or reattaches rebuilds its terminal from the stored events. The live stream sends each chunk twice (a
// terminal_chunk and a stored terminal.output), so only the replayed stream turns the stored one into terminal text.

const stored = (payload: unknown) => ({ id: 'e:1', type: 'terminal.output', sequence: 7, createdAt: 1, runId: 'r1', payload });

describe('replayed command output', () => {
  it('a resumed stream shows the stored output in the terminal, tied to its tool call', () => {
    const env = makeEnv();
    const event = normalizeStreamPayload(stored({ command: 'npm test', stream: 'stdout', chunk: 'ok 1\n', toolCallId: 'tc1' }), 'resume');
    expect(event).toMatchObject({ type: 'terminal_chunk', chunk: 'ok 1\n', stream: 'stdout', toolCallId: 'tc1' });
    handleAgentEvent(event!, env.deps, env.state);
    expect(env.terminal.join('')).toContain('ok 1');
  });

  it('the live stream keeps its own terminal_chunk and ignores the stored copy, so nothing shows twice', () => {
    const env = makeEnv();
    const live = normalizeStreamPayload({ type: 'structured_event', event: stored({ stream: 'stdout', chunk: 'once\n' }) }, 'initial');
    handleAgentEvent(live!, env.deps, env.state);
    expect(env.terminal.join('')).toBe('');
  });

  it('input echoes and malformed payloads are not shown', () => {
    expect(normalizeStreamPayload(stored({ stream: 'stdin', chunk: 'secret typed' }), 'resume')).toMatchObject({ type: 'structured_event' });
    expect(normalizeStreamPayload(stored({ stream: 'stdout' }), 'resume')).toMatchObject({ type: 'structured_event' });
    expect(normalizeStreamPayload(stored(null), 'resume')).toMatchObject({ type: 'structured_event' });
  });
});
