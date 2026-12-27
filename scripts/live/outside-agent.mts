/** One outside agent, live, in a throwaway folder and its guarded mode: outside-agent.mts <agent> <folder>. Uses the person's own plan. */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { OutsideAgent, OutsideSignal } from '@/lib/agents/outside/types';

const [, , which = '', folder = ''] = process.argv;
const agents: Record<string, () => Promise<OutsideAgent>> = {
  claude: async () => (await import('@/lib/agents/outside/claudeCode')).claudeCode,
  codex: async () => (await import('@/lib/agents/outside/codex')).codex,
  antigravity: async () => (await import('@/lib/agents/outside/antigravity')).antigravity,
  opencode: async () => (await import('@/lib/agents/outside/opencode')).opencode,
};
const agent = await agents[which]?.();
if (!agent || !folder.includes('codoptic-agent-bench')) throw new Error('Usage: outside-agent.mts claude|codex|antigravity|opencode <folder under codoptic-agent-bench>');
const began = Date.now();
const say = (...items: unknown[]) => console.log(`${((Date.now() - began) / 1000).toFixed(1)}s`, ...items.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))));
say('status', await agent.status());
say('models', (await agent.models()).slice(0, 12));
say('allowance', await agent.allowance());
let session = '';
let text = '';
const onSignal = (signal: OutsideSignal) => {
  if (signal.type === 'session') session = signal.id;
  if (signal.type === 'text') text += signal.newMessage ? `\n${signal.text}` : signal.text;
  else if (signal.type !== 'reasoning') say(signal.type, JSON.stringify(signal).slice(0, 300));
  if (signal.type === 'ask') void opened.answer(signal.ask.id, { allow: true });
};
const model = process.env.OUTSIDE_MODEL;
let opened = await agent.open({ cwd: folder, access: 'guarded', model, onSignal });
const turn = opened.send('Create a file hello.txt that holds the word hi. Then run: sleep 6; cat hello.txt. Say in one short sentence what it printed.');
setTimeout(() => void opened.steer('Also create bye.txt that holds the word bye.').then((when) => say('steer', when)), 6_000);
say('turn', await turn);
await opened.close();
say('files', existsSync(path.join(folder, 'hello.txt')) ? readFileSync(path.join(folder, 'hello.txt'), 'utf8') : 'no hello.txt', existsSync(path.join(folder, 'bye.txt')) ? 'bye.txt too' : 'no bye.txt');
say('text', text.slice(0, 600));
text = '';
opened = await agent.open({ cwd: folder, access: 'guarded', model, resume: session, onSignal });
say('resumed', await opened.send('Which file did you create first? Answer with its name only.'));
await opened.close();
process.exit(0);
