import { chatTurnWithTools, type ProviderSession, type ToolSpec } from '@/lib/agent/providers';
import type { EvalModel } from './runAttempt';

/**
 * C12: the judge for an example with no code check. It is the session's own model, asked blind: it is given the expected result and
 * the answer, never which version wrote the answer, and never the other version. A reply it cannot read is null ("not judged"),
 * which is neither a pass nor a fail.
 */
const JUDGE_TOOL: ToolSpec = {
  name: 'record_judgement',
  description: 'Whether the answer meets the expected result.',
  inputSchema: { type: 'object', properties: { passed: { type: 'boolean' } }, required: ['passed'] },
};

const INSTRUCTIONS = 'You check one answer against the result that was expected. Say whether the answer meets the expected result. Call record_judgement once with passed true or false. An empty answer, an unclear answer, or one that says the task could not be done does not meet it.';

export type JudgeFn = (expected: string, answer: string, signal: AbortSignal) => Promise<boolean | null>;

function readPassed(turn: { text: string; toolCalls: Array<{ name: string; input?: unknown }> }): boolean | null {
  const fromCall = turn.toolCalls.find((call) => call.name === JUDGE_TOOL.name)?.input as { passed?: unknown } | undefined;
  if (fromCall && typeof fromCall.passed === 'boolean') return fromCall.passed;
  const start = turn.text.indexOf('{');
  const end = turn.text.lastIndexOf('}');
  if (start === -1 || end < start) return null;
  try {
    const parsed = JSON.parse(turn.text.slice(start, end + 1)) as { passed?: unknown };
    return typeof parsed.passed === 'boolean' ? parsed.passed : null;
  } catch {
    return null;
  }
}

export function modelJudge(model: EvalModel): JudgeFn {
  const session: ProviderSession = { id: model.providerId, model: model.model, endpoint: model.endpoint, apiKey: model.apiKey ?? '' };
  return async (expected, answer, signal) => {
    const turn = await chatTurnWithTools(
      session,
      [
        { role: 'system', content: INSTRUCTIONS },
        { role: 'user', content: `Expected result:\n${expected.slice(0, 4_000)}\n\nAnswer:\n${answer.slice(0, 8_000)}` },
      ],
      [JUDGE_TOOL],
      { signal, toolChoice: 'required', maxTokens: 400, usage: { kind: 'check', agent: 'codoptic' } },
    );
    return readPassed(turn);
  };
}
