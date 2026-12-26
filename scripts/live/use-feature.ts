// Tries a change in a browser with the real model, on a project folder. Usage:
//   npx tsx --tsconfig tsconfig.json --env-file=.env.local scripts/live/use-feature.ts <folder> "<request>" <changed file>...
import os from 'node:os';
import path from 'node:path';
import { BrowserController } from '@/lib/code-space/runtime/browserController';
import { useFeature } from '@/lib/code-space/runtime/screenCheck/useFeature';
import { TerminalRunner } from '@/lib/code-space/runtime/terminalRunner';

const [folder, request, ...changedPaths] = process.argv.slice(2);
if (!folder || !request || !changedPaths.length) throw new Error('Give a folder, a request and the changed files.');
process.env.CODOPTIC_STATE_DIR ??= path.join(os.tmpdir(), 'codoptic-use-feature');
const startedAt = Date.now();
void useFeature({ session: { id: 'freerouter', model: process.env.FREE_ROUTER_MODEL ?? 'fr-code', apiKey: '' }, root: path.resolve(folder), runId: 'run:live-use', request, changedPaths, browser: new BrowserController(), terminal: new TerminalRunner(), onStep: process.env.STEPS ? (did, showed) => console.log(`> ${did}\n${showed.slice(0, Number(process.env.STEPS))}`) : undefined }).then((result) => {
  console.log(`${Math.round((Date.now() - startedAt) / 1000)} s`, result?.status, result?.note ?? '');
  for (const item of result?.tried ?? []) console.log(`${item.verdict.toUpperCase()}: ${item.asked}\n   ${item.steps}\n   ${item.seen}`);
  process.exit(0);
});
