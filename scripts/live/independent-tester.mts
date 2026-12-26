/** Runs the independent tester on a finished change: npx tsx --tsconfig tsconfig.json scripts/live/independent-tester.mts <project> <request file> <changed file>... */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { listRepositoryFiles } from '@/lib/code-space/runtime/repoMap';
import { testIndependently } from '@/lib/code-space/runtime/independentTests/tester';

const [project, requestFile, ...changed] = process.argv.slice(2);
if (!project || !requestFile || !changed.length) throw new Error('Give a project, a request file and the changed files.');
const root = path.resolve(project);
const written = new Set(execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: root, encoding: 'utf8' }).split('\n').map((line) => line.slice(3)).filter(Boolean));
const started = Date.now();
const result = await testIndependently({ session: { id: 'freerouter', model: process.env.FREE_ROUTER_MODEL || 'fr-code', apiKey: '' }, root, request: await readFile(requestFile, 'utf8'), changed, written, projectFiles: await listRepositoryFiles(root) });
for (const point of result.points) {
  const fault = result.faults.find((item) => item.point.id === point.id);
  console.log(fault ? 'FAULT' : result.held.includes(point.id) ? 'held ' : 'open ', point.id, point.requirement.slice(0, 150));
  if (fault) console.log('       ', fault.why.slice(0, 260), '|', fault.evidence.replace(/\s+/g, ' ').slice(0, 140));
}
console.log(result.status, `${result.faults.length} faults, ${result.held.length} held, ${result.open.length} open, ${Math.round((Date.now() - started) / 1000)} s`, result.note ? `\nlast problem: ${result.note}` : '');
if (process.env.TESTER_OUT) await writeFile(process.env.TESTER_OUT, JSON.stringify(result, null, 1));
