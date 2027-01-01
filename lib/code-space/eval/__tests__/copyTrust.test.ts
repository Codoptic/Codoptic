import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { setLiveTurnForTests } from '@/lib/agent/providers';
import { InstructionLoader } from '../../runtime/instructionLoader';
import { grantWorkspaceTrust, instructionHash } from '../../runtime/workspaceTrust';
import { projectTrustMissing, runtimeAttempt } from '../runAttempt';
import { inThrowawayCopy } from '../throwawayCopy';

// The version being compared has to reach the model as the agent's or skill's own instructions. Trust is kept by folder, and a
// throwaway copy is a new folder, so before 1 January 2027 no agent was loaded in a copy and both versions answered the same.

const PROJECT_FILES: Record<string, string> = {
  'src.ts': 'export const answer = 1;\n',
  'package.json': JSON.stringify({ name: 'demo', private: true, scripts: { test: 'node check.js' } }, null, 2),
  'check.js': [
    "const fs = require('fs');",
    "const source = fs.readFileSync('src.ts', 'utf8');",
    "if (!source.includes('answer = 42')) { console.error('answer is not 42'); process.exit(1); }",
    "console.log('check passed');",
    '',
  ].join('\n'),
};


let state = '';
let project = '';
let home = '';
const previous = process.env.CODOPTIC_STATE_DIR;
const previousHome = process.env.HOME;
beforeAll(() => {
  // Temporary folders inside the repository: the runtime refuses the system temporary folder for projects.
  state = mkdtempSync(path.join(process.cwd(), '.tmp-trust-state-'));
  project = mkdtempSync(path.join(process.cwd(), '.tmp-trust-project-'));
  // The copies folder is under the home folder: a temporary home keeps the test from touching the person's cache.
  home = mkdtempSync(path.join(process.cwd(), '.tmp-trust-home-'));
  process.env.HOME = home;
  process.env.CODOPTIC_STATE_DIR = state;
  for (let n = 0; n < 60; n += 1) writeFileSync(path.join(project, `part${n}.ts`), `export const part${n} = ${n};\n`, 'utf8');
  for (const [name, text] of Object.entries(PROJECT_FILES)) writeFileSync(path.join(project, name), text, 'utf8');
  // The comparison copies the project's last commit, so the project must be a repository with one.
  const git = (args: string[]) => spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: project, encoding: 'utf8' });
  git(['init', '-q']);
  git(['add', '.']);
  git(['commit', '-q', '-m', 'start']);
});
afterAll(() => {
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  rmSync(state, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}

const seen: ChatMessage[][] = [];
// The scripted model does what a real one is told: it starts the named helper, or reads the named skill, then finishes.
setLiveTurnForTests(async function* (_session, messages) {
  seen.push([...messages]);
  const called = messages.flatMap((m) => m.toolCalls ?? []).map((call) => call.name);
  const has = (text: string) => messages.some((m) => m.content.includes(text));
  const isHelper = messages[0]?.role === 'system' && messages[0].content.includes('Instructions for this agent');
  if (!isHelper && has('Use the custom agent') && !called.includes('spawn_subagent')) {
    yield { type: 'final', turn: turn({ toolCalls: [{ id: 's1', name: 'spawn_subagent', input: { agent: 'fix', task: 'Say hi.' } }] }) };
  } else if (!isHelper && has('/fix') && !called.includes('read_skill') && !called.includes('spawn_subagent')) {
    yield { type: 'final', turn: turn({ toolCalls: [{ id: 'k1', name: 'read_skill', input: { id: 'fix' } }] }) };
  } else {
    yield { type: 'final', turn: turn({ text: 'Done.', stopReason: 'end_turn', toolCalls: [{ id: `done${seen.length}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Done.' } }] }) };
  }
});
beforeEach(() => { seen.length = 0; });

const version = (marker: string) => `---\nname: fix\ndescription: Fixes things\n---\n${marker} always say hello.`;
const model = { providerId: 'openai' as const, model: 'scripted', apiKey: 'test-key' };
/** The text as the helper's own instructions, or as the skill the model asked to read. The file also shows up among the project's
 * files, which is not the same: there it is only something in the repository. */
const given = (kind: 'agent' | 'skill', marker: string) => seen.some((messages) => messages.some((m) => m.role === (kind === 'agent' ? 'system' : 'tool') && JSON.stringify(m).includes(marker)));

describe('the compared version reaches the model', () => {
  it.each(['agent', 'skill'] as const)('each version of an %s is loaded in its own copy, as in the trusted project', async (kind) => {
    for (const marker of ['MARKER-ONE', 'MARKER-TWO']) {
      await inThrowawayCopy(project, (dir) => runtimeAttempt(model, { kind, name: 'fix' })({ dir, version: version(marker), input: 'Say hi.', signal: new AbortController().signal }));
    }
    expect(given(kind, 'MARKER-ONE')).toBe(true);
    expect(given(kind, 'MARKER-TWO')).toBe(true);
  }, 120_000);

  it('says what is missing when the project is not trusted, and starts once it is', async () => {
    expect(await projectTrustMissing(null)).toBeNull();
    mkdirSync(path.join(project, '.codoptic', 'agents'), { recursive: true });
    writeFileSync(path.join(project, '.codoptic', 'agents', 'fix.md'), version('SAVED'), 'utf8');
    expect(await projectTrustMissing(project)).toContain('answer the trust question');
    await grantWorkspaceTrust(project, instructionHash(await new InstructionLoader().loadProjectInstructions(project)));
    expect(await projectTrustMissing(project)).toBeNull();
  });

  it('trusts only the copy, and only inside the run', async () => {
    const outside = await inThrowawayCopy(project, async (dir) => {
      await runtimeAttempt(model, { kind: 'skill', name: 'fix' })({ dir, version: version('X'), input: 'Say hi.', signal: new AbortController().signal });
      return new InstructionLoader().loadProjectInstructions(dir);
    });
    expect(outside.length).toBeGreaterThan(0);
    expect(outside.every((item) => item.trusted !== true)).toBe(true);
  }, 120_000);
});
