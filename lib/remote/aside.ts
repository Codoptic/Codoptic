import type { ProviderSession } from '@/lib/agent/providers';
import { getLiveRunThread } from '@/lib/code-space/runtime/liveRunThreads';
import { readRunRecord } from '@/lib/code-space/runtime/runIndex';
import { resolveProviderCredentials } from '@/lib/code-space/runtime/run/shared';
import { loadSessionThread } from '@/lib/code-space/runtime/sessionThreadStore';
import { acquireSideSlot, buildSideMessages, buildSideSnapshot, sideSnapshotBudget, streamSideAnswer } from '@/lib/code-space/runtime/sideQuestion';
import { describeProviderFailure } from '@/lib/code-space/runtime/providerFailureText';
import { clientMessage } from '@/lib/code-space/runtime/publicErrors';
import { redactSecretText } from '@/lib/security/secrets';
import { isLive } from './inbox';
import type { ActResult } from './types';

/**
 * A side question about a run, answered from a copy of its conversation. Nothing is written to the run: no message, no
 * steering, no run slot. The model has no tools, so it cannot change a file or run a command.
 */

const no = (code: string, said: string): ActResult => ({ ok: false, code, said });

export async function askAside(runId: string, question: string): Promise<ActResult> {
  const live = getLiveRunThread(runId);
  let messages;
  let root: string;
  let session: Pick<ProviderSession, 'id' | 'model'> & { endpoint?: string; apiKey: string };
  if (live) {
    messages = live.exportThread();
    root = live.root;
    session = { id: live.providerId, model: live.model, endpoint: live.endpoint, apiKey: live.apiKey };
  } else {
    // A run that has ended: its saved conversation answers, with the credentials the Mac already holds.
    const run = await readRunRecord(runId, isLive);
    if (!run) return no('gone', 'That run is no longer in the list.');
    const saved = await loadSessionThread(run.sessionId, run.projectRoot).catch(() => null);
    if (!saved) return no('gone', 'There is no saved conversation for this run yet.');
    messages = saved.messages;
    root = run.projectRoot;
    session = { id: 'freerouter', model: run.model ?? '', apiKey: '' };
  }
  let credentials: { apiKey: string; endpoint?: string };
  try {
    credentials = await resolveProviderCredentials(root, { providerId: session.id, apiKey: session.apiKey, endpoint: session.endpoint });
  } catch (error) {
    return no('not_possible', clientMessage(error));
  }
  if (!credentials.apiKey && session.id !== 'local') return no('not_possible', `No API key is set for ${session.id}, so the side question cannot be answered.`);
  const release = acquireSideSlot(runId);
  if (!release) return no('busy', 'This run already has side questions in progress. Wait for one to finish.');
  try {
    const snapshot = buildSideSnapshot(messages, sideSnapshotBudget(session.model));
    const answer = await streamSideAnswer({
      session: { id: session.id, model: session.model, endpoint: credentials.endpoint, apiKey: credentials.apiKey || 'local' },
      messages: buildSideMessages({ snapshot, history: [], question }),
      onDelta: () => undefined,
    });
    const said = redactSecretText(answer).trim();
    return { ok: true, said: said ? 'Answered. The run has not been disturbed.' : 'No answer came back.', runId, answer: said || undefined };
  } catch (error) {
    return no('failed', describeProviderFailure(clientMessage(error), session.model));
  } finally {
    release();
  }
}
