/** A whole Codoptic run done by another agent, in a throwaway project: outside-run.mts <agent> <folder under codoptic-agent-bench>. Guarded; uses the person's own plan. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [, , id = '', base = ''] = process.argv;
if (!base.includes('codoptic-agent-bench')) throw new Error('Usage: outside-run.mts claude-code|codex|antigravity|opencode <new folder under codoptic-agent-bench>');
const root = path.join(base, 'project');
const state = path.join(base, 'state');
mkdirSync(path.join(root, 'test'), { recursive: true });
mkdirSync(state, { recursive: true });
Object.assign(process.env, { CODOPTIC_STATE_DIR: state, CODE_SPACE_EVENT_STORE_DIR: path.join(state, 'events'), CODOPTIC_TRUST_FILE: path.join(state, 'trust.json'), CODOPTIC_RULES_FILE: path.join(state, 'rules.json') });
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd: root }).toString();
writeFileSync(path.join(root, 'package.json'), '{"name":"small","type":"module","scripts":{"test":"node --test"}}\n');
writeFileSync(path.join(root, 'slug.mjs'), 'export const slug = (text) => text.replace(/ /g, "-");\n');
writeFileSync(path.join(root, 'test/slug.test.mjs'), "import { test } from 'node:test'; import assert from 'node:assert'; import { slug } from '../slug.mjs';\ntest('one space', () => assert.equal(slug('a b'), 'a-b'));\n");
git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-qm', 'start');

const { AgentRuntime, AgentRuntimeRequestSchema } = await import('@/lib/code-space/runtime/agentRuntime');
const began = Date.now();
const say = (...items: unknown[]) => console.log(`${((Date.now() - began) / 1000).toFixed(0)}s`, ...items.map((item) => (typeof item === 'string' ? item : JSON.stringify(item)?.slice(0, 260))));
const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
async function run(content: string): Promise<void> {
  say('==', content);
  messages.push({ role: 'user', content });
  let text = '';
  let latest = '';
  await new AgentRuntime().run(AgentRuntimeRequestSchema.parse({ sessionId: `live-${id}`, projectRoot: root, projectName: 'small', messages, apiKey: '', mode: 'code', autonomy: 'auto_safe_tools', agent: { id, ...(process.env.OUTSIDE_MODEL ? { model: process.env.OUTSIDE_MODEL } : {}) } }), (event) => {
    const item = event as { type: string } & Record<string, unknown>;
    if (item.type === 'text_delta') { latest = item.newMessage ? String(item.delta) : latest + String(item.delta); text += item.delta; }
    else if (item.type === 'structured_event') { const { type, payload } = item.event as { type: string; payload: unknown }; if (/^(run\.|review|verification|approval|user\.|independent)/.test(type)) say(type, payload ?? ''); }
    else if (!/delta|structured|usage|heartbeat/.test(item.type)) say(item.type, item);
  });
  messages.push({ role: 'assistant', content: latest });
  say('said', latest.slice(0, 500));
}
await run('slug() in slug.mjs must lower the case, join words with one hyphen, drop every other punctuation mark, and leave no hyphen at either end. Fix it and add tests for each of these.');
await run('Which of my rules did the old code already keep? One sentence, change nothing.');
const copies = git('worktree', 'list').trim().split('\n').map((line) => line.split(' ')[0]!);
say('branches', git('branch', '-a').replace(/\s+/g, ' '), git('log', '--all', '--oneline').replace(/\n/g, ' | '));
for (const copy of copies) if (existsSync(path.join(copy, 'slug.mjs'))) say(copy, readFileSync(path.join(copy, 'slug.mjs'), 'utf8').slice(0, 250));
process.exit(0);
