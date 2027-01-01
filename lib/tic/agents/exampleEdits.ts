/**
 * Adds, edits and deletes the examples of a Tic agent from its own card. An example is an input with the result it should give.
 * Nothing is sent or run by these; the agent's version and its fingerprint do not change, since examples are not part of a version.
 */
import { listTics, setTicAgent } from '../store';
import { AGENT_EXAMPLES_MAX } from './agentFile';

export type ExampleEditResult = { ok: true; text: string } | { ok: false; reason: string };

const INPUT_MAX = 500;
const EXPECTED_MAX = 500;

/** The words a person typed, tidied: runs of spaces become one, and the ends are cut. Empty is refused by the caller. */
const tidy = (value: string, max: number) => value.replace(/\s+/g, ' ').trim().slice(0, max);

async function agentOf(ticId: string) {
  const tic = (await listTics()).find((item) => item.id === ticId);
  return tic?.agent ? { tic, agent: tic.agent } : null;
}

export async function addExample(ticId: string, input: string, expected: string): Promise<ExampleEditResult> {
  const found = await agentOf(ticId);
  if (!found) return { ok: false, reason: 'That Tic has no agent.' };
  const next = { input: tidy(input, INPUT_MAX), expected: tidy(expected, EXPECTED_MAX) };
  if (!next.input) return { ok: false, reason: 'Give the input for the example.' };
  if (!next.expected) return { ok: false, reason: 'Say what it should give.' };
  const examples = found.agent.examples ?? [];
  if (examples.some((example) => example.input === next.input)) return { ok: false, reason: 'That input is already an example.' };
  if (examples.length >= AGENT_EXAMPLES_MAX) return { ok: false, reason: `An agent keeps up to ${AGENT_EXAMPLES_MAX} examples. Delete one first.` };
  await setTicAgent(ticId, { ...found.agent, examples: [...examples, next] });
  return { ok: true, text: 'Example added. Try the agent to check it.' };
}

export async function editExample(ticId: string, index: number, input: string, expected: string): Promise<ExampleEditResult> {
  const found = await agentOf(ticId);
  if (!found) return { ok: false, reason: 'That Tic has no agent.' };
  const examples = found.agent.examples ?? [];
  if (!Number.isInteger(index) || index < 0 || index >= examples.length) return { ok: false, reason: 'That example is no longer in the agent.' };
  const next = { input: tidy(input, INPUT_MAX), expected: tidy(expected, EXPECTED_MAX) };
  if (!next.input) return { ok: false, reason: 'Give the input for the example.' };
  if (!next.expected) return { ok: false, reason: 'Say what it should give.' };
  if (examples.some((example, at) => at !== index && example.input === next.input)) return { ok: false, reason: 'Another example has that input.' };
  await setTicAgent(ticId, { ...found.agent, examples: examples.map((example, at) => (at === index ? next : example)) });
  return { ok: true, text: 'Example saved. Try the agent to check it.' };
}

export async function deleteExample(ticId: string, index: number): Promise<ExampleEditResult> {
  const found = await agentOf(ticId);
  if (!found) return { ok: false, reason: 'That Tic has no agent.' };
  const examples = found.agent.examples ?? [];
  if (!Number.isInteger(index) || index < 0 || index >= examples.length) return { ok: false, reason: 'That example is no longer in the agent.' };
  await setTicAgent(ticId, { ...found.agent, examples: examples.filter((_, at) => at !== index) });
  return { ok: true, text: 'Example deleted.' };
}

/** The agent's examples in the order they were added, for the agent card. Empty when the Tic has no agent. */
export async function examplesOf(ticId: string): Promise<Array<{ input: string; expected: string }>> {
  return (await agentOf(ticId))?.agent.examples ?? [];
}
