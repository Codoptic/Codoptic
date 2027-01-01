import { execFileSync } from 'node:child_process';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { forgetConversationRecords } from '../conversationRecord';

// Sessions of one conversation, run with the real ToolExecutor, and checked against a model of who wrote which line:
// the conversation's own lines are committed; a file the person wrote in is left out and named. Sequential calls here;
// overlapping calls are covered by the cases in commitOwnWork.test.ts.

const FILES = ['kept.js', 'mine.js', 'other.txt'];
type Op =
  | { k: 'agentEdit'; f: string }
  | { k: 'helperEdit'; f: string }
  | { k: 'agentCmd'; f: string }
  | { k: 'read'; f: string }
  | { k: 'helperRead'; f: string }
  | { k: 'list' }
  | { k: 'question' }
  | { k: 'person'; f: string };

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

function ctxFor(root: string, runId: string, helper: boolean): CodeAgentContext {
  return {
    root, runId, projectId: 'sessions', sessionId: 'conv-sessions', autonomy: 'full_access_local', emit: () => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(FILES),
    artifacts: new Map(), checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    userRequest: 'Change the files.', scratchFiles: new Set(), ...(helper ? { isSubagent: true } : {}),
  } as unknown as CodeAgentContext;
}

/** Runs one session and returns what failed against the model (an empty list when the commit is right). */
async function runSession(ops: Op[]): Promise<string[]> {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'sessions-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  const root = await mkdtemp(path.join(process.cwd(), '.tmp-sessions-'));
  const failures: string[] = [];
  try {
    git(root, 'init', '-q', '-b', 'main');
    const lines = new Map<string, string[]>();
    for (const f of FILES) {
      await writeFile(path.join(root, f), `base ${f}\n`, 'utf8');
      lines.set(f, [`base ${f}`]);
    }
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'base');
    const agentWrote = new Set<string>();
    const personWrote = new Set<string>();
    const executor = new ToolExecutor();
    const main = ctxFor(root, 'run-main', false);
    const helper = ctxFor(root, 'run-helper', true);
    const call = (c: ToolCall, ctx: CodeAgentContext) => executor.execute(c, ctx);
    for (const [i, op] of ops.entries()) {
      if (op.k === 'agentEdit' || op.k === 'helperEdit') {
        const ctx = op.k === 'agentEdit' ? main : helper;
        const list = lines.get(op.f)!;
        const last = list[list.length - 1]!;
        const result = await call({ id: `e${i}`, name: 'edit_file', input: { edits: [{ path: op.f, search: last, replace: `${last}\nAGENT ${i}`, reason: 'session' }] } }, ctx);
        if (result.isError) failures.push(`op ${i}: edit of ${op.f} failed: ${result.content}`);
        list.push(`AGENT ${i}`);
        agentWrote.add(op.f);
      } else if (op.k === 'agentCmd') {
        const result = await call({ id: `c${i}`, name: 'run_command', input: { command: `echo 'AGENT ${i}' >> ${op.f}` } }, main);
        if (result.isError) failures.push(`op ${i}: command on ${op.f} failed: ${result.content}`);
        lines.get(op.f)!.push(`AGENT ${i}`);
        agentWrote.add(op.f);
      } else if (op.k === 'read') {
        await call({ id: `r${i}`, name: 'read_file', input: { path: op.f } }, main);
      } else if (op.k === 'helperRead') {
        await call({ id: `r${i}`, name: 'read_file', input: { path: op.f } }, helper);
      } else if (op.k === 'list') {
        await call({ id: `l${i}`, name: 'list_files', input: {} }, main);
      } else if (op.k === 'question') {
        await call({ id: `q${i}`, name: 'ask_clarifying_questions', input: { questions: [{ question: 'Which?', rationale: 'It matters.', options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] }] } }, main);
      } else {
        await appendFile(path.join(root, op.f), `PERSON ${i}\n`, 'utf8');
        lines.get(op.f)!.push(`PERSON ${i}`);
        personWrote.add(op.f);
      }
    }
    const result = await call({ id: 'commit', name: 'git_commit', input: { message: 'session' } }, main);
    for (const f of FILES) {
      const committed = agentWrote.has(f) && !personWrote.has(f);
      const head = git(root, 'show', `HEAD:${f}`);
      const disk = await readFile(path.join(root, f), 'utf8');
      if (committed) {
        if (head !== disk) failures.push(`${f}: committed text ${JSON.stringify(head)} is not what is on disk ${JSON.stringify(disk)}`);
        if (/PERSON/.test(head)) failures.push(`${f}: the person's line was committed`);
      } else {
        if (head !== `base ${f}\n`) failures.push(`${f}: was committed, but it should be left out`);
        if (personWrote.has(f) && !result.content.includes(f)) failures.push(`${f}: left out without being named`);
      }
    }
    return failures;
  } finally {
    forgetConversationRecords();
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(root, { recursive: true, force: true });
    await rm(stateDir, { recursive: true, force: true });
  }
}

const SESSIONS: Array<{ name: string; ops: Op[] }> = [
  { name: 'session 1: edit, read, edit, commit, nobody else', ops: [{ k: 'agentEdit', f: 'kept.js' }, { k: 'read', f: 'kept.js' }, { k: 'agentEdit', f: 'kept.js' }] },
  { name: 'session 2: the person edits a file the conversation never touched', ops: [{ k: 'agentEdit', f: 'kept.js' }, { k: 'person', f: 'mine.js' }, { k: 'list' }, { k: 'agentEdit', f: 'other.txt' }] },
  { name: 'session 3: command, read, question, helper edit, listing', ops: [{ k: 'agentCmd', f: 'other.txt' }, { k: 'read', f: 'other.txt' }, { k: 'question' }, { k: 'helperEdit', f: 'mine.js' }, { k: 'list' }] },
  { name: 'session 4: the person writes first, then the conversation edits and reads', ops: [{ k: 'person', f: 'kept.js' }, { k: 'agentEdit', f: 'kept.js' }, { k: 'read', f: 'kept.js' }] },
  { name: 'session 5: helper and command and person on one file', ops: [{ k: 'agentEdit', f: 'mine.js' }, { k: 'helperEdit', f: 'mine.js' }, { k: 'agentCmd', f: 'mine.js' }, { k: 'person', f: 'mine.js' }] },
  { name: 'session 6: person edits between reads', ops: [{ k: 'agentEdit', f: 'kept.js' }, { k: 'read', f: 'kept.js' }, { k: 'person', f: 'kept.js' }, { k: 'read', f: 'kept.js' }] },
  { name: 'session 7: helper on another file, questions, two edits of one file', ops: [{ k: 'agentEdit', f: 'kept.js' }, { k: 'helperEdit', f: 'other.txt' }, { k: 'question' }, { k: 'agentEdit', f: 'kept.js' }, { k: 'read', f: 'other.txt' }] },
  { name: 'session 8: helper reads and writes, the person then writes the helper\'s file', ops: [{ k: 'helperEdit', f: 'other.txt' }, { k: 'helperRead', f: 'other.txt' }, { k: 'list' }, { k: 'agentEdit', f: 'mine.js' }, { k: 'person', f: 'other.txt' }] },
  { name: 'session 9: commands and reads with an edit on another file', ops: [{ k: 'agentCmd', f: 'kept.js' }, { k: 'agentCmd', f: 'kept.js' }, { k: 'read', f: 'kept.js' }, { k: 'list' }, { k: 'agentEdit', f: 'mine.js' }, { k: 'question' }] },
  { name: 'session 10: the person changes two files the conversation did not write', ops: [{ k: 'person', f: 'mine.js' }, { k: 'person', f: 'other.txt' }, { k: 'agentEdit', f: 'kept.js' }, { k: 'agentCmd', f: 'kept.js' }, { k: 'read', f: 'mine.js' }] },
];

describe('ten ordinary sessions of one conversation', () => {
  for (const session of SESSIONS) {
    it(session.name, async () => {
      expect(await runSession(session.ops)).toEqual([]);
    }, 60_000);
  }
});

// Seeded random trials: CODOPTIC_TRIALS=<count> [CODOPTIC_SEED=<n>] runs them. Off by default, to keep the suite quick.
const trials = Number(process.env.CODOPTIC_TRIALS ?? 0);
describe.skipIf(!trials)('random sessions against the model', () => {
  it(`${trials} random sessions`, async () => {
    let seed = Number(process.env.CODOPTIC_SEED ?? 1);
    const next = () => {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T,>(items: T[]): T => items[Math.floor(next() * items.length)]!;
    const kinds: Array<Op['k']> = ['agentEdit', 'agentEdit', 'helperEdit', 'agentCmd', 'read', 'helperRead', 'list', 'question', 'person', 'person'];
    let failed = 0;
    const examples: string[] = [];
    for (let trial = 0; trial < trials; trial++) {
      const count = 4 + Math.floor(next() * 11);
      const ops: Op[] = [];
      for (let i = 0; i < count; i++) {
        const k = pick(kinds);
        ops.push(k === 'list' || k === 'question' ? ({ k } as Op) : ({ k, f: pick(FILES) } as Op));
      }
      const failures = await runSession(ops);
      if (failures.length) {
        failed++;
        if (examples.length < 5) examples.push(`trial ${trial}: ${JSON.stringify(ops)} -> ${failures.join('; ')}`);
      }
    }
    process.stdout.write(`\nRANDOM trials ${trials}, failures ${failed}\n${examples.join('\n')}\n`);
    expect(failed).toBe(0);
  }, 3_600_000);
});
