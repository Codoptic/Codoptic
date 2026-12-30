/**
 * Try it: the agent runs on its examples in a rehearsal. Reads are run for real. Anything that writes, sends, posts,
 * buys, deletes or reaches outside is not run: it is recorded as "would do" and given a canned result to continue with.
 * The real tools are never called in a rehearsal, so nothing leaves this Mac and nothing is changed. Nothing here reads a
 * grant either: a rehearsal sends nothing, so no agreement is needed.
 */
import type { ActionKind } from '../policy';
import type { AgentExample, AgentFile } from './agentFile';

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
  steps: RehearsalStep[];
  why: string;
}

export interface RehearsalReport {
  passed: number;
  total: number;
  results: ExampleResult[];
  /** Set when an example failed: what to change first. */
  suggestion?: string;
}

const READ_ONLY: ReadonlySet<ActionKind> = new Set(['read']);

/** Words of more than three letters that the expected result names. */
const keywords = (text: string): string[] => [...new Set(text.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [])];

/** Default judge: at least half of the words the expected result names appear in the output. Injectable. */
export function defaultJudge(expected: string, output: string): { passed: boolean; why: string } {
  const words = keywords(expected);
  if (!words.length) return { passed: output.trim().length > 0, why: 'The expected result names no words, so any reply counts.' };
  const found = words.filter((word) => output.toLowerCase().includes(word)).length;
  const passed = found / words.length >= 0.5;
  return { passed, why: `${found} of ${words.length} expected words appear in the result.` };
}

export async function rehearse(
  agent: AgentFile,
  tools: readonly RehearsalTool[],
  runner: RehearsalRunner,
  judge: (expected: string, output: string) => { passed: boolean; why: string } = defaultJudge,
): Promise<RehearsalReport> {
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
    try {
      output = await runner(example, call);
      verdict = judge(example.expected, output);
    } catch (error) {
      verdict = { passed: false, why: `The run stopped: ${error instanceof Error ? error.message : 'an error'}.` };
    }
    results.push({ input: example.input, expected: example.expected, output, passed: verdict.passed, steps, why: verdict.why });
  }
  const passed = results.filter((result) => result.passed).length;
  const failed = results.find((result) => !result.passed);
  return {
    passed,
    total: results.length,
    results,
    ...(failed ? { suggestion: `The example “${failed.input}” did not give what you expected. Tighten the instructions for that case, or change the expected result.` } : {}),
  };
}

/** The sentence the person sees for a step that was not run. */
function previewOf(name: string, input: Record<string, unknown>): string {
  const who = Array.isArray(input.to) ? input.to.filter((item): item is string => typeof item === 'string').join(', ') : typeof input.to === 'string' ? input.to : '';
  const target = who ? ` to ${who}` : '';
  return `${name}${target}`;
}
