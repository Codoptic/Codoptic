// A small git project for the improve-by-number tests: a slow constant (DELAY) the measure reads, a check that keeps it exported,
// and the measure script from the loop harness. Written into a temporary folder; the tests never use the person's projects.
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { BENCH } from '@/lib/improve/__tests__/loopHarness';

const UNIT = `import { readFileSync } from 'node:fs';
const src = readFileSync('src/speed.ts', 'utf8');
if (!src.includes('DELAY')) { console.error('no DELAY'); process.exit(1); }
console.log('unit test passes');
`;

const CHECK = `import { readFileSync } from 'node:fs';
const src = readFileSync('src/speed.ts', 'utf8');
if (!/export const DELAY = \\d+;/.test(src)) { console.error('DELAY must stay exported'); process.exit(1); }
console.log('checks pass');
`;

export function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
}

export async function makeImproveProject(base: string, delay = 200): Promise<string> {
  const project = path.join(base, 'project');
  await fs.mkdir(path.join(project, 'src'), { recursive: true });
  await fs.mkdir(path.join(project, 'scripts'), { recursive: true });
  await fs.writeFile(path.join(project, 'src', 'speed.ts'), `export const DELAY = ${delay};\n`);
  await fs.writeFile(path.join(project, 'scripts', 'bench.mjs'), BENCH);
  await fs.writeFile(path.join(project, 'scripts', 'check.mjs'), CHECK);
  await fs.writeFile(path.join(project, 'scripts', 'unit.mjs'), UNIT);
  await fs.writeFile(path.join(project, 'package.json'), JSON.stringify({ name: 'demo', private: true, scripts: { bench: 'node scripts/bench.mjs', test: 'node scripts/unit.mjs', check: 'node scripts/check.mjs' } }, null, 2) + '\n');
  git(project, ['init', '-q', '-b', 'main']);
  git(project, ['add', '-A']);
  git(project, ['commit', '-q', '-m', 'init']);
  return project;
}
