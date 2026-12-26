/**
 * Runs other coding agents (Claude Code, Codex, OpenCode) on the reverse-engineer-and-rebuild tasks of re-bench.ts.
 * Each works in a throwaway copy, may edit files and run tests, and sees none of the user's own agent settings.
 *
 *   npx tsx scripts/agent-bench/external.ts a <agent> <task> <label>   # write SPEC.md
 *   npx tsx scripts/agent-bench/external.ts pool <task> <label>        # join every agent's spec, Codoptic's included
 *   npx tsx scripts/agent-bench/external.ts b <agent> <task> <label>   # rebuild from the pooled spec, then grade
 */
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RE_BASE, RE_TASKS, copyProject, gradeB, prepareB, promptA, promptB, type ReTask } from './re-bench';

type Agent = 'claude' | 'codex' | 'opencode';
const AGENTS: Agent[] = ['claude', 'codex', 'opencode'];
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const LIMIT_MS = 45 * 60_000;
export const TEST_COMMANDS = ['node *', 'npm test*', 'npm run test*', 'npx vitest*'];

/** The shell's environment without any credential: each tool signs in its own way, and tests need none. */
function cleanEnv(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name, value]) => value !== undefined && !/KEY|TOKEN|SECRET|PASSWORD|^CLAUDE|^FREE_ROUTER|^ANTHROPIC|^OPENAI/i.test(name)),
  ) as Record<string, string>;
}

function localEnv(name: string): string {
  const line = readFileSync(path.join(REPO_ROOT, '.env.local'), 'utf8').split('\n').find((entry) => entry.startsWith(`${name}=`));
  return (line?.slice(name.length + 1) ?? '').trim().replace(/^["']|["']$/g, '');
}

/** OpenCode gets its own settings folder, so the user's stay untouched. The key is passed by name, never written. */
function openCodeHome(): Record<string, string> {
  const home = path.join(os.tmpdir(), 'codoptic-bench-opencode');
  mkdirSync(path.join(home, 'config', 'opencode'), { recursive: true });
  writeFileSync(
    path.join(home, 'config', 'opencode', 'opencode.json'),
    JSON.stringify({
      provider: { freerouter: { npm: '@ai-sdk/openai-compatible', options: { baseURL: '{env:BENCH_BASE_URL}', apiKey: '{env:BENCH_API_KEY}' }, models: { 'fr-code': {} } } },
      model: 'freerouter/fr-code',
      share: 'disabled',
      autoupdate: false,
      permission: { edit: 'allow', webfetch: 'deny', external_directory: 'deny', bash: { '*': 'deny', 'ls*': 'allow', 'cat *': 'allow', 'grep *': 'allow', ...Object.fromEntries(TEST_COMMANDS.map((command) => [command, 'allow'])) } },
    }),
  );
  return { XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'), BENCH_BASE_URL: localEnv('FREE_ROUTER_BASE_URL'), BENCH_API_KEY: localEnv('FREE_ROUTER_API_KEY') };
}

function invocation(agent: Agent, prompt: string, dir: string): { command: string; args: string[]; env: Record<string, string> } {
  if (agent === 'claude') {
    return {
      command: 'claude',
      args: [
        '-p', prompt, '--model', 'claude-haiku-5-5', '--permission-mode', 'acceptEdits', '--setting-sources', '', '--strict-mcp-config',
        '--output-format', 'stream-json', '--verbose',
        '--allowedTools', ...TEST_COMMANDS.map((command) => `Bash(${command.replace(/ ?\*$/, ':*')})`),
        '--disallowedTools', 'WebFetch', 'WebSearch',
      ],
      env: cleanEnv(),
    };
  }
  if (agent === 'codex') {
    return { command: 'codex', args: ['exec', '-m', 'gpt-6-luna', '--sandbox', 'workspace-write', '--ignore-user-config', '--ephemeral', '--json', '-C', dir, prompt], env: cleanEnv() };
  }
  return { command: path.join(os.homedir(), '.npm-global/bin/opencode'), args: ['run', '--pure', '--format', 'json', '--dir', dir, prompt], env: { ...cleanEnv(), ...openCodeHome() } };
}

async function run(agent: Agent, prompt: string, dir: string, transcript: string): Promise<{ seconds: number; exit: string; readOriginal: boolean }> {
  const { command, args, env } = invocation(agent, prompt, dir);
  const started = Date.now();
  const log = createWriteStream(transcript);
  const exit = await new Promise<string>((resolve) => {
    const child = spawn(command, args, { cwd: dir, env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    const timer = setTimeout(() => process.kill(-child.pid!, 'SIGKILL'), LIMIT_MS);
    child.on('error', (error) => resolve(`failed to start: ${error.message}`));
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve(signal ? `killed (${signal})` : `exit ${code}`);
    });
  });
  await new Promise<void>((resolve) => log.end(resolve));
  // A copy is all an agent is meant to see: a mention of the real project in its transcript voids the result.
  const readOriginal = readFileSync(transcript, 'utf8').includes(path.join(os.homedir(), 'Downloads/projects') + path.sep);
  return { seconds: Math.round((Date.now() - started) / 1000), exit, readOriginal };
}

const taskById = (id: string): ReTask => {
  const task = RE_TASKS.find((entry) => entry.id === id);
  if (!task) throw new Error(`Unknown task ${id}`);
  return task;
};
const folder = (label: string, agent: string, task: string, phase: 'A' | 'B') => path.join(RE_BASE, label, agent, task, phase);
const specOf = (dir: string) => (existsSync(path.join(dir, 'SPEC.md')) ? readFileSync(path.join(dir, 'SPEC.md'), 'utf8') : '');
const pooledPath = (label: string, task: string) => path.join(folder(`${label}-pooled`, 'codoptic', task, 'A'), 'SPEC.md');

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (command === 'smoke') {
    // Proves an agent starts, edits and runs a test under these settings before hours are spent on it.
    const dir = path.join(RE_BASE, 'smoke', rest[0]!);
    mkdirSync(dir, { recursive: true });
    const outcome = await run(rest[0] as Agent, 'Create add.js exporting add(a, b), then a check.js that asserts add(1, 2) === 3 with node:assert, and run it with node. Reply with one line.', dir, `${dir}.transcript.jsonl`);
    console.log(JSON.stringify({ ...outcome, files: ['add.js', 'check.js'].filter((file) => existsSync(path.join(dir, file))) }));
    return;
  }
  if (command === 'pool') {
    const [taskId, label] = rest as [string, string];
    const parts = [...AGENTS, 'codoptic'].map((agent) => specOf(folder(label, agent, taskId, 'A'))).filter((spec) => spec.length > 0);
    const target = pooledPath(label, taskId);
    mkdirSync(path.dirname(target), { recursive: true });
    // Unnamed and in a fixed order, so no rebuild can favour its own author's notes by name.
    writeFileSync(target, [`# Specification\n\n${parts.length} independent analyses of the same project follow. Where they disagree, go by the code that is still there.`, ...parts.map((part, i) => `\n\n---\n\n# Analysis ${i + 1}\n\n${part}`)].join(''));
    console.log(`pooled ${parts.length} specs: ${target}`);
    return;
  }
  const [agent, taskId, label] = rest as [Agent, string, string];
  if (!AGENTS.includes(agent) || (command !== 'a' && command !== 'b')) throw new Error('usage: external.ts a|b <claude|codex|opencode> <task> <label> | pool <task> <label>');
  const task = taskById(taskId);
  const dir = folder(label, agent, task.id, command === 'a' ? 'A' : 'B');
  if (command === 'a') copyProject(task, dir);
  else prepareB(task, readFileSync(pooledPath(label, task.id), 'utf8'), dir);
  const outcome = await run(agent, command === 'a' ? promptA(task) : promptB(task), dir, `${dir}.transcript.jsonl`);
  const result = { agent, task: task.id, phase: command, ...outcome, ...(command === 'a' ? { specChars: specOf(dir).length } : { score: gradeB(task, dir) }) };
  writeFileSync(`${dir}.result.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
}

// Only when run by name: the probes import the command list from here.
if (process.argv[1] && path.resolve(process.argv[1]).endsWith('agent-bench/external.ts')) void main();
