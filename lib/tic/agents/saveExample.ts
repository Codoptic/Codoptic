/**
 * Saves one row of the last "Try it" as an example of the agent, with one press. The expected result is filled from the run's
 * own answer, for the person to check: a row the agent got wrong keeps its wrong answer until the person changes it. Nothing is
 * sent or run by saving.
 */
import { listTics, setTicAgent } from '../store';
import { AGENT_EXAMPLES_MAX } from './agentFile';
import { readLastTry } from './lastTry';
import { canCorrect, canSaveAsExample } from './rowOffers';

export type SaveExampleResult = { ok: true; text: string } | { ok: false; reason: string };

export async function saveLastTryExample(ticId: string, index: number): Promise<SaveExampleResult> {
  const last = await readLastTry(ticId);
  const row = Number.isInteger(index) ? last?.examples[index] : undefined;
  if (!row) return { ok: false, reason: 'There is no run to save from. Try the agent first.' };
  const tic = (await listTics()).find((item) => item.id === ticId);
  if (!tic?.agent) return { ok: false, reason: 'That Tic has no agent.' };
  const examples = tic.agent.examples ?? [];
  if (examples.some((example) => example.input === row.input.slice(0, 500))) return { ok: false, reason: 'That input is already an example.' };
  if (examples.length >= AGENT_EXAMPLES_MAX) return { ok: false, reason: `An agent keeps up to ${AGENT_EXAMPLES_MAX} examples, and this one has them all.` };
  const expected = row.output.replace(/\s+/g, ' ').trim().slice(0, 500);
  if (!expected) return { ok: false, reason: 'The run gave no answer to save.' };
  await setTicAgent(ticId, { ...tic.agent, examples: [...examples, { input: row.input.slice(0, 500), expected }] });
  return { ok: true, text: 'Saved as an example. Its expected result is the run’s answer: check it.' };
}

export { canCorrect, canSaveAsExample } from './rowOffers';

/** C14: changes the expected result of the example with this input. The input must still be an example of the agent. */
export async function correctExpected(ticId: string, input: string, expected: string): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
  const text = expected.replace(/\s+/g, ' ').trim().slice(0, 500);
  if (!text) return { ok: false, reason: 'The expected result cannot be empty.' };
  const tic = (await listTics()).find((item) => item.id === ticId);
  if (!tic?.agent) return { ok: false, reason: 'That Tic has no agent.' };
  const examples = tic.agent.examples ?? [];
  const key = input.slice(0, 500);
  if (!examples.some((example) => example.input === key)) return { ok: false, reason: 'That example is no longer in the agent.' };
  await setTicAgent(ticId, { ...tic.agent, examples: examples.map((example) => (example.input === key ? { ...example, expected: text } : example)) });
  return { ok: true, text: 'The expected result is corrected. Try the agent again to see the change.' };
}
