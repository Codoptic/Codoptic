/**
 * Live check of run_script: the same task on a real model, reporting how many model turns and tool calls it took.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/live/script-tool.mts <empty folder> [model]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { firstPoolKey } from '@/lib/agent/providers/keyPool';
import { AgentRuntime } from '@/lib/code-space/runtime/agentRuntime';

const root = path.resolve(process.argv[2] ?? '');
if (!process.argv[2] || !existsSync(root) || readdirSync(root).some((name) => name !== 'src')) throw new Error('Give an empty folder.');
mkdirSync(path.join(root, 'src'), { recursive: true });
writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'probe', type: 'module', scripts: { test: 'node --test' } }));
for (let i = 1; i <= 12; i += 1) writeFileSync(path.join(root, 'src', `m${i}.mjs`), `// module ${i}\nexport function area${i}(w, h) {\n  return w * h * ${i};\n}\n`);
writeFileSync(path.join(root, 'src', 'all.test.mjs'), `import test from 'node:test';\nimport assert from 'node:assert';\n${Array.from({ length: 12 }, (_, i) => `import { area${i + 1} } from './m${i + 1}.mjs';`).join('\n')}\ntest('negative sizes are refused', () => {\n${Array.from({ length: 12 }, (_, i) => `  assert.throws(() => area${i + 1}(-1, 2), RangeError);\n  assert.equal(area${i + 1}(2, 3), ${6 * (i + 1)});`).join('\n')}\n});\n`);
execFileSync('git', ['init', '-q'], { cwd: root });

const calls: Array<{ id: string; name: string }> = [];
const failed: string[] = [];
let turns = 0;
let summary = '';
const started = Date.now();
await new AgentRuntime().run(
  {
    sessionId: `script-${started}`, projectRoot: root, projectName: 'probe', mode: 'code', model: process.argv[3] ?? process.env.FREE_ROUTER_MODEL ?? 'fr-code', providerId: 'freerouter', apiKey: firstPoolKey('freerouter'),
    openTabs: [], toolBudget: 60, autonomy: 'full_access_local', attachments: [],
    messages: [{ role: 'user', content: 'Every areaN function in src/m1.mjs to src/m12.mjs must throw a RangeError when w or h is negative. Change all twelve files and run the tests.' }],
  } as never,
  (event) => {
    const item = event as unknown as Record<string, unknown>;
    if (item.type === 'tool_start') {
      calls.push({ id: String(item.toolCallId), name: String(item.tool) });
      if (item.tool === 'run_script') console.log(`--- script\n${String((item.input as { code?: string }).code).slice(0, 1500)}\n---`);
    }
    if (item.type === 'tool_result' && item.tool === 'run_script') console.log(String(item.output).slice(0, 600));
    if (item.type === 'tool_result' && item.error) failed.push(`${String(item.tool)}: ${String(item.error).slice(0, 160)}`);
    if (item.type === 'agent_done') summary = String(item.summary);
    if (JSON.stringify(item).includes('spend.updated')) turns += 1;
  },
);
let passed = true;
try {
  execFileSync('node', ['--test'], { cwd: root, stdio: 'pipe' });
} catch {
  passed = false;
}
console.log(JSON.stringify({ seconds: Math.round((Date.now() - started) / 1000), turns, direct: calls.filter((call) => !/\.\d+$/.test(call.id)).map((call) => call.name), insideScripts: calls.filter((call) => /\.\d+$/.test(call.id)).length, failed, passed, summary: summary.slice(0, 300), readme: readFileSync(path.join(root, 'src/m7.mjs'), 'utf8') }, null, 1));
