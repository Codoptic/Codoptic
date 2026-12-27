/** Runs the independent tester on a finished change: npx tsx --tsconfig tsconfig.json scripts/live/independent-tester.mts <project> <request file> <changed file>... */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { listRepositoryFiles } from '@/lib/code-space/runtime/repoMap';
import { asBefore } from '@/lib/code-space/runtime/validationBaseline';
import { testIndependently } from '@/lib/code-space/runtime/independentTests/tester';

const [project, requestFile, ...changed] = process.argv.slice(2);
if (!project || !requestFile || !changed.length) throw new Error('Give a project, a request file and the changed files.');
const root = path.resolve(project);
const written = new Set(execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: root, encoding: 'utf8' }).split('\n').map((line) => line.slice(3)).filter(Boolean));
// Before the run is the last commit.
const ledger = new Map(await Promise.all(changed.map(async (file) => {
  let beforeContent = '';
  let existedBefore = true;
  try { beforeContent = execFileSync('git', ['show', `HEAD:${file}`], { cwd: root, encoding: 'utf8', stdio: 'pipe' }); } catch { existedBefore = false; }
  return [file, { beforeContent, afterContent: await readFile(path.join(root, file), 'utf8'), deleted: false, existedBefore }] as const;
})));
const started = Date.now();
const before = (file: string) => { const entry = ledger.get(file); return entry && (entry.existedBefore ? entry.beforeContent : null); };
const result = await testIndependently({ timeUp: AbortSignal.timeout(8 * 60_000), before, session: { id: 'freerouter', model: process.env.FREE_ROUTER_MODEL || 'fr-code', apiKey: '' }, root, request: await readFile(requestFile, 'utf8'), changed, written, projectFiles: await listRepositoryFiles(root), asBefore: (work) => asBefore(root, ledger, work) });
for (const point of result.points) {
  const fault = result.faults.find((item) => item.point.id === point.id);
  console.log(fault ? 'FAULT' : result.held.includes(point.id) ? 'held ' : 'open ', point.id, point.requirement.slice(0, 150), '|', point.asked?.slice(0, 90));
  if (fault) console.log('       ', fault.why.slice(0, 260), '|', fault.evidence.replace(/\s+/g, ' ').slice(0, 140));
}
console.log(result.status, `${result.faults.length} faults, ${result.held.length} held, ${result.open.length} open, ${Math.round((Date.now() - started) / 1000)} s`, result.note ? `\nlast problem: ${result.note}` : '');
if (process.env.TESTER_OUT) await writeFile(process.env.TESTER_OUT, JSON.stringify(result, null, 1));
