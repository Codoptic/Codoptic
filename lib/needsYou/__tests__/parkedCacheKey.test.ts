import { afterEach, describe, expect, it } from 'vitest';
import { parkToolCall, takeParkedToolCall } from '@/lib/code-space/runtime/pendingToolApproval';
import { codeFingerprint } from '../collect';

// The Code runs part of Needs you is reused while its fingerprint holds. A run's own approvals must be in that fingerprint: the run's
// record is written to disk only now and then, so a second approval while the run already waits would otherwise stay unseen for up to 30 s.
const parked: string[] = [];
const park = (toolCallId: string, runId: string) => {
  parkToolCall({ toolCallId, runId, name: 'run_command', input: { command: 'npm test' }, createdAt: Date.now() });
  parked.push(toolCallId);
};
afterEach(() => parked.splice(0).forEach((id) => takeParkedToolCall(id)));

describe('the Needs you memo notices every parked approval', () => {
  it('changes when a run parks an approval, and again when the same run parks another', async () => {
    const before = await codeFingerprint();
    park('memo-1', 'run-memo');
    const one = await codeFingerprint();
    park('memo-2', 'run-memo');
    const two = await codeFingerprint();
    expect(one).not.toBe(before);
    expect(two).not.toBe(one);
  });
});
