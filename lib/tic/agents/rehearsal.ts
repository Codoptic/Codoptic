/**
 * Try it: the agent runs on its examples in a rehearsal. Reads are run for real. Anything that writes, sends, posts,
 * buys, deletes or reaches outside is not run: it is recorded as "would do" and given a canned result to continue with.
 * The real tools are never called in a rehearsal, so nothing leaves this Mac and nothing is changed. Nothing here reads a
 * grant either: a rehearsal sends nothing, so no agreement is needed.
 */
import { toolWords } from './words';
import type { ActionKind } from '../policy';
import type { AgentExample, AgentFile } from './agentFile';
import { isOutage } from '../../code-space/runtime/goalJudge';

export interface RehearsalTool {
  name: string;
  kind: ActionKind;
  /** The real call. Used only for reads, and never in a rehearsal of anything else. */
  run: (input: Record<string, unknown>) => Promise<string>;
}

export interface RehearsalStep {
  tool: string;
  kind: ActionKind;
  mode: 'ran' | 'would do';
  /** What the step did, or what it would have done, in plain words. */
  text: string;
}

/** A call the rehearsal makes for the agent. Unknown names are refused. */
export type RehearsalCall = (name: string, input: Record<string, unknown>) => Promise<string>;

/** Runs the agent on one example with the given calls. Injected: a fake model in tests, the real loop in the app. */
export type RehearsalRunner = (example: AgentExample, call: RehearsalCall) => Promise<string>;

export interface ExampleResult {
  input: string;
  expected: string;
  output: string;
  passed: boolean;
  /** The model could not answer (a provider outage). Such an example is not run: it is neither a pass nor a fail. */
  notRun?: boolean;
  steps: RehearsalStep[];
  why: string;
}

export interface RehearsalReport {
  passed: number;
  /** Examples that were run and got an answer. Examples not run because no model answered are left out. */
  total: number;
  /** Examples the model could not answer for. */
  notRun: number;
  results: ExampleResult[];
  /** Set when an example failed: what to change first. */
  suggestion?: string;
}

const READ_ONLY: ReadonlySet<ActionKind> = new Set(['read']);

/** Words of more than three letters that the expected result names. */
const keywords = (text: string): string[] => [...new Set(text.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [])];

export type Judge = (expected: string, output: string) => Promise<{ passed: boolean; why: string }> | { passed: boolean; why: string };

/**
 * The default when no judge is given: it judges nothing and says so. A keyword match is not a judgement, so a rehearsal
 * without a judge never passes an example.
 */
export const noJudge: Judge = () => ({ passed: false, why: 'No check was run on this result. Read it and judge it yourself.' });

/** Keeps the words of an expected result that the output must carry. Used by tests as a fixed check, never by the app. */
export const keywordsOf = keywords;

export async function rehearse(agent: AgentFile, tools: readonly RehearsalTool[], runner: RehearsalRunner, judge: Judge = noJudge): Promise<RehearsalReport> {
  const known = new Map(tools.filter((tool) => agent.tools.includes(tool.name)).map((tool) => [tool.name, tool]));
  const results: ExampleResult[] = [];
  for (const example of agent.examples) {
    const steps: RehearsalStep[] = [];
    const call: RehearsalCall = async (name, input) => {
      const tool = known.get(name);
      if (!tool) {
        steps.push({ tool: name, kind: 'read', mode: 'would do', text: `${name} is not a tool this agent may use, so it was refused.` });
        return 'Refused: this agent may not use that tool.';
      }
      if (READ_ONLY.has(tool.kind)) {
        const output = await tool.run(input);
        steps.push({ tool: name, kind: tool.kind, mode: 'ran', text: `Read with ${name}.` });
        return output;
      }
      const preview = previewOf(name, input);
      steps.push({ tool: name, kind: tool.kind, mode: 'would do', text: preview });
      return `Rehearsal: recorded that this would ${preview.toLowerCase()}. Nothing was changed.`;
    };
    let output = '';
    let verdict: { passed: boolean; why: string };
    let notRun = false;
    try {
      output = await runner(example, call);
      verdict = await judge(example.expected, output);
    } catch (error) {
      // A provider that could not answer says nothing about the agent, so it is not counted as a fail.
      if (isOutage(error)) {
        notRun = true;
        verdict = { passed: false, why: 'Not run: the model did not answer. Try again when it is reachable.' };
      } else {
        verdict = { passed: false, why: `The run stopped: ${error instanceof Error ? error.message : 'an error'}.` };
      }
    }
    results.push({ input: example.input, expected: example.expected, output, passed: verdict.passed, ...(notRun ? { notRun: true } : {}), steps, why: verdict.why });
  }
  const ran = results.filter((result) => !result.notRun);
  const passed = ran.filter((result) => result.passed).length;
  const failed = ran.find((result) => !result.passed);
  return {
    passed,
    total: ran.length,
    notRun: results.length - ran.length,
    results,
    ...(failed ? { suggestion: `The example “${failed.input}” did not give what you expected. Tighten the instructions for that case, or change the expected result.` } : {}),
  };
}

/** The sentence the person sees for a step that was not run. */
function previewOf(name: string, input: Record<string, unknown>): string {
  const who = Array.isArray(input.to) ? input.to.filter((item): item is string => typeof item === 'string').join(', ') : typeof input.to === 'string' ? input.to : '';
  const target = who ? ` to ${who}` : '';
  return `${toolWords(name)}${target}`;
}
