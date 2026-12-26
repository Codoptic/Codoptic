import { spawn } from 'node:child_process';
import { isRecognisedCheckCommand, ranNoTests, testsFailedInOutput } from './checkCommands';

/**
 * rtk (https://github.com/rtk-ai/rtk, Apache-2.0), when it is installed, shortens what the model reads of a long test run that passed.
 *
 * The command itself is never rewritten: it is approved, run, recorded and shown to the person as typed, and `rtk pipe` only sees a copy
 * of its output. Measured on 26 December 2026 with rtk 0.46, its filters drop the assertion of a failed vitest test, 28 of 30 commits of a
 * git log and most folders of a find. So it is used only where nothing is left to learn: every test passed, and every line that goes is one
 * the runner prints for a passing test. The runner's own closing lines are kept as they are, because rtk leaves out the skipped tests.
 */

/** Below this there is nothing worth saving. */
const MIN_CHARS = 1_500;
const CLOSING_LINES = 10;
const LIMIT_MS = 3_000;

/** The runners rtk has a filter for, told by how their closing summary looks. */
const RUNNERS: Array<{ filter: string; summary: RegExp }> = [
  { filter: 'vitest', summary: /^\s*Test Files\s+\d+ passed/m },
  { filter: 'pytest', summary: /^=+ .*\b\d+ passed\b.* =+\s*$/m },
  { filter: 'cargo-test', summary: /^test result: ok\. /m },
];

/** The lines a runner prints for a run with nothing to report. Any other line (a warning, something a test printed) was put there to be read. */
const ROUTINE = [
  /^\s*$/,
  /^> \S/, // the script npm announces
  /^\s*RUN\s+v\d/,
  /^\s*✓ /,
  /^\S+\.py(?:::\S+ PASSED|\s+\.+)\s+\[\s*\d+%\]$/,
  /^(?:=+ test session starts =+|platform |rootdir: |plugins: |cachedir: |collecting |collected \d)/,
  /^test \S+ \.\.\. ok$/,
  /^running \d+ tests?$/,
];

export type Condense = (filter: string, text: string) => Promise<string | null>;

/** The command with a leading `cd folder &&`, a closing `| tail` or `| head` and stream joins taken off, or null when it does more than one thing. */
function onlyCommand(line: string): string | null {
  const rest = line.trim().replace(/^cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*&&\s*/, '').replace(/\s*\|\s*(?:tail|head)(?:\s+-n?\s*\d+)?\s*$/, '').replace(/\s*2>&1\s*$/, '');
  return /[;\n&|<>`]|\$\(/.test(rest) ? null : rest;
}

/** Where the output starts, after the exit code and the command. */
function outputStart(content: string, line: string): number {
  const at = content.indexOf(`$ ${line}\n`);
  return at < 0 ? -1 : at + line.length + 3;
}

/** The lines the model would not see: all but the closing ones. */
function leftOut(content: string, line: string): string[] | null {
  const start = outputStart(content, line);
  return start < 0 ? null : content.slice(start).trimEnd().split('\n').slice(0, -CLOSING_LINES);
}

/** The filter for this result, or null when the model should read all of it. */
export function filterFor(line: string, content: string): string | null {
  if (content.length < MIN_CHARS) return null;
  const command = onlyCommand(line);
  if (!command || !isRecognisedCheckCommand(command)) return null;
  if (testsFailedInOutput(content) || ranNoTests(content)) return null;
  const runner = RUNNERS.find(({ summary }) => summary.test(content));
  return runner && leftOut(content, line)?.every((text) => ROUTINE.some((pattern) => pattern.test(text))) ? runner.filter : null;
}

/** The model's copy of a command's result. `content` comes back unchanged whenever rtk is absent, fails, or has nothing to offer. */
export async function modelCopy(input: { line: string; content: string; isError?: boolean; artifactId?: string }, condense: Condense = rtkPipe): Promise<string> {
  const { line, content } = input;
  if (input.isError || !input.artifactId || process.env.CODOPTIC_RTK === 'off') return content;
  const filter = filterFor(line, content);
  if (!filter) return content;
  const start = outputStart(content, line);
  const digest = (await condense(filter, content.slice(start)))?.trim();
  if (!digest) return content;
  const closing = content.slice(start).trimEnd().split('\n').slice(-CLOSING_LINES).join('\n');
  const short = `${content.slice(0, start)}${digest}\n[all tests passed and printed nothing else; the list of them is left out, read_artifact id=${input.artifactId} has it]\n${closing}`;
  return short.length < content.length * 0.8 ? short : content;
}

/** Set once rtk turned out not to be there, so it is looked for only once. */
let missing = false;

const rtkPipe: Condense = (filter, text) => {
  if (missing) return Promise.resolve(null);
  return new Promise((resolve) => {
    // Its telemetry stays off here whatever the person chose for their own shell.
    const child = spawn('rtk', ['pipe', '-f', filter], { stdio: ['pipe', 'pipe', 'ignore'], timeout: LIMIT_MS, env: { ...process.env, RTK_TELEMETRY_DISABLED: '1' } });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
    child.stdin.on('error', () => undefined);
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') missing = true;
      resolve(null);
    });
    child.on('close', (code) => resolve(code === 0 ? out : null));
    child.stdin.end(text);
  });
};
