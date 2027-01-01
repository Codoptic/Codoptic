import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { AgentRuntime } from '../runtime/agentRuntime';
import { clampAutonomy } from '../runtime/autonomyCeiling';
import { comparisonSessionId, withWritesHeld } from '../runtime/evalHold';
import { InstructionLoader } from '../runtime/instructionLoader';
import { stopJobsOf } from '../runtime/backgroundJobs';
import { AgentRuntimeRequestSchema, type AgentRuntimeRequest } from '../runtime/run/schemas';
import { resolveProviderCredentials } from '../runtime/run/shared';
import type { Attempt } from './compareItem';

/**
 * Runs one Code Space agent or skill once, with the real agent runtime, in the run's own copy. The version's text is written into
 * the copy where the runtime loads it from, so the copy runs exactly the version being compared. Runs are unattended: an approval
 * nobody answers is declined. A provider outage is thrown as an outage (see isOutage in goalJudge.ts), so it is never a fail.
 */
export interface EvalModel {
  providerId: AgentRuntimeRequest['providerId'];
  model: string;
  apiKey?: string;
  endpoint?: string;
}

export interface EvalTarget {
  kind: 'agent' | 'skill';
  name: string;
}

/** Provider failures that clear by waiting: the same set the runtime retries. */
const OUTAGE_KINDS = new Set(['rate_limit', 'upstream', 'no_first_token', 'gateway_limit']);

/**
 * Checked before the first run: a comparison whose model has no key never starts, so nothing is counted. The fact is the one the
 * runtime checks before a run (resolveProviderCredentials); a local model needs no key. Returns the sentence for the person, or null.
 */
export async function providerKeyMissing(model: EvalModel, root: string): Promise<string | null> {
  if (model.providerId === 'local') return null;
  try {
    const { apiKey } = await resolveProviderCredentials(root, { providerId: model.providerId, apiKey: model.apiKey ?? '', endpoint: model.endpoint, model: model.model });
    if (apiKey) return null;
  } catch (error) {
    return error instanceof Error ? `${error.message.slice(0, 200)} Nothing was compared.` : `The "${model.providerId}" provider cannot be used. Nothing was compared.`;
  }
  return `The "${model.providerId}" provider has no key set, so nothing was compared. Add its key in Settings, then compare again.`;
}

export function versionFileFor(dir: string, target: EvalTarget): string {
  return target.kind === 'agent'
    ? path.join(dir, '.codoptic', 'agents', `${target.name}.md`)
    : path.join(dir, '.codoptic', 'skills', target.name, 'SKILL.md');
}

export function messageFor(target: EvalTarget, input: string): string {
  return target.kind === 'agent' ? `Use the custom agent "${target.name}" for this task.\n\n${input}` : `/${target.name}\n\n${input}`;
}

/**
 * Adds one model turn's tokens to a run's total. A turn that reports none adds nothing. Returns undefined until a turn has
 * reported a count, so a run with no count is never shown as a free run.
 */
export function addTurnTokens(total: { input: number; output: number } | undefined, payload: Record<string, unknown>): { input: number; output: number } | undefined {
  const input = typeof payload.promptTokens === 'number' && Number.isFinite(payload.promptTokens) ? payload.promptTokens : undefined;
  const output = typeof payload.completionTokens === 'number' && Number.isFinite(payload.completionTokens) ? payload.completionTokens : undefined;
  if (input === undefined && output === undefined) return total;
  return { input: (total?.input ?? 0) + (input ?? 0), output: (total?.output ?? 0) + (output ?? 0) };
}

/**
 * Whether the person trusts the project a comparison copies. An agent or skill of a project that isn't trusted is never loaded,
 * so comparing it would measure nothing: the comparison does not start, and this says why. Null when it may start.
 */
export async function projectTrustMissing(root: string | null): Promise<string | null> {
  if (root === null) return null;
  const loaded = await new InstructionLoader().loadProjectInstructions(root);
  if (!loaded.length || loaded.some((item) => item.trusted === true)) return null;
  return "Codoptic does not use this project's agents, skills and rules until you trust them, so there is nothing to compare yet. Send a message in this project and answer the trust question, then compare again.";
}

/** One attempt in a copy. The caller has checked projectTrustMissing: the copy then counts as trusted, for this run only. */
export function runtimeAttempt(model: EvalModel, target: EvalTarget): Attempt {
  return async ({ dir, version, input, signal }) => {
    const file = versionFileFor(dir, target);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, version, { encoding: 'utf8', mode: 0o600 });
    const id = randomBytes(6).toString('hex');
    const request = AgentRuntimeRequestSchema.parse({
      sessionId: comparisonSessionId(id),
      projectRoot: dir,
      projectName: 'Saved example run',
      messages: [{ role: 'user', content: messageFor(target, input) }],
      model: model.model,
      providerId: model.providerId,
      apiKey: model.apiKey ?? '',
      endpoint: model.endpoint,
      mode: 'code',
      autonomy: clampAutonomy('auto_safe_tools').value,
      unattended: true,
    });
    const answers: string[] = [];
    const toolsUsed = new Set<string>();
    let tokens: { input: number; output: number } | undefined;
    let failure = undefined as Error | undefined;
    // B9: the whole run, its helpers and its scripts are held: nothing it does may leave the throwaway copy.
    // A background command started by the run ends with it: it must not outlive the copy it runs in.
    let runId: string | undefined;
    try {
      await withWritesHeld(() => new AgentRuntime().run(
        request,
        (event) => {
          if (event.type === 'agent_error') failure = new Error(String(event.message ?? 'The run failed.'));
          if (event.type !== 'structured_event') return;
          const { type, payload } = event.event;
          const fields = (payload ?? {}) as Record<string, unknown>;
          if (type === 'message.assistant.completed' && typeof fields.content === 'string') answers.push(fields.content);
          if (type === 'tool.started' && typeof fields.tool === 'string') toolsUsed.add(fields.tool);
          if (type === 'model.turn') tokens = addTurnTokens(tokens, fields);
          if (type === 'run.failed') {
            const message = typeof fields.message === 'string' ? fields.message : 'The model did not answer.';
            failure = OUTAGE_KINDS.has(String(fields.kind)) ? Object.assign(new Error(message), { status: 503 }) : new Error(message);
          }
        },
        signal,
        // B10: a comparison run is the app's own kind of hidden run: no alert, Needs you, inbox or recent-run entry (see alerts/service.ts).
        { comparisonId: request.sessionId, onRunId: (started) => { runId = started; } },
      ), { trustedCopy: dir });
    } finally {
      if (runId) stopJobsOf(runId);
    }
    if (failure) throw failure;
    return { answer: answers.at(-1) ?? '', toolsUsed: [...toolsUsed], ...(tokens ? { tokens } : {}) };
  };
}
