/**
 * What a person does with another agent beyond one clean run, in a throwaway project: it asks and is answered, it is stopped in the
 * middle and goes on, and another agent takes the session over. outside-journey.mts <first agent> <second agent> <new folder under codoptic-agent-bench>.
 * Guarded; uses the person's own plans.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [, , first = '', second = '', base = ''] = process.argv;
if (!base.includes('codoptic-agent-bench')) throw new Error('Usage: outside-journey.mts <first agent> <second agent> <new folder under codoptic-agent-bench>');
const root = path.join(base, 'project');
const state = path.join(base, 'state');
mkdirSync(root, { recursive: true });
mkdirSync(state, { recursive: true });
Object.assign(process.env, { CODOPTIC_STATE_DIR: state, CODE_SPACE_EVENT_STORE_DIR: path.join(state, 'events'), CODOPTIC_TRUST_FILE: path.join(state, 'trust.json'), CODOPTIC_RULES_FILE: path.join(state, 'rules.json') });
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd: root }).toString();
writeFileSync(path.join(root, 'notes.txt'), 'The harbour opens at seven.\n');
git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-qm', 'start');

const { AgentRuntime, AgentRuntimeRequestSchema } = await import('@/lib/code-space/runtime/agentRuntime');
const { formatClarificationAnswers } = await import('@/lib/code-space/clarificationAnswers');
const { abortRun } = await import('@/lib/code-space/runtime/runAbortRegistry');
type Questions = Parameters<typeof formatClarificationAnswers>[0];
const models: Record<string, string | undefined> = { 'claude-code': process.env.CLAUDE_MODEL, codex: process.env.CODEX_MODEL, antigravity: process.env.ANTIGRAVITY_MODEL, opencode: process.env.OPENCODE_MODEL };
const began = Date.now();
const say = (...items: unknown[]) => console.log(`${((Date.now() - began) / 1000).toFixed(0)}s`, ...items.map((item) => (typeof item === 'string' ? item : JSON.stringify(item)?.slice(0, 260))));
const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
async function run(id: string, content: string, stopAfterMs?: number) {
  say('==', id, content.slice(0, 200));
  messages.push({ role: 'user', content });
  let latest = '';
  let questions: Questions | undefined;
  let runId = '';
  const timer = stopAfterMs ? setTimeout(() => say('stop', abortRun(runId)), stopAfterMs) : undefined;
  await new AgentRuntime().run(AgentRuntimeRequestSchema.parse({ sessionId: 'journey', projectRoot: root, projectName: 'small', messages, apiKey: '', mode: 'code', autonomy: 'auto_safe_tools', agent: { id, ...(models[id] ? { model: models[id] } : {}) } }), (event) => {
    const item = event as { type: string } & Record<string, unknown>;
    if (item.type === 'text_delta') latest = item.newMessage ? String(item.delta) : latest + String(item.delta);
    if (Array.isArray(item.questions)) questions = item.questions as Questions;
    if (item.type === 'structured_event') {
      const { type, payload, runId: of } = item.event as { type: string; payload: unknown; runId: string };
      runId ||= of;
      if (/^run\./.test(type)) say(type, payload ?? '');
    }
  });
  clearTimeout(timer);
  messages.push({ role: 'assistant', content: latest });
  say('said', latest.slice(0, 400));
  return { questions, latest };
}

const asked = await run(first, 'Before you do anything, use your question tool to ask me which colour I want, with the options Red and Green. After my answer, write that one word to colour.txt.');
say('questions', asked.questions ?? 'NONE');
if (asked.questions) await run(first, formatClarificationAnswers(asked.questions, Object.fromEntries(asked.questions.map((question) => [question.id, ['Green']]))));
await run(first, 'Write a file for each number from 1 to 60, named n1.txt to n60.txt, each made with its own separate command, and say the number before each one.', 20_000);
await run(first, 'I stopped you. Do not write more of them. In one sentence: which colour did I choose?');
const over = await run(second, 'Another agent worked here before you. From our conversation and the files, say in one sentence which colour I chose, and append that word to notes.txt.');
say('second agent knows', /green/i.test(over.latest));
const copies = git('worktree', 'list').trim().split('\n').map((line) => line.split(' ')[0]!);
for (const copy of copies) say(copy, execFileSync('sh', ['-c', 'cat colour.txt notes.txt 2>/dev/null; ls | grep -c "^n[0-9]"; true'], { cwd: copy }).toString().replace(/\n/g, ' | '));
process.exit(0);
