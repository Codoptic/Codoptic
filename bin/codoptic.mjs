#!/usr/bin/env node
// Launches scripts/codoptic.ts with the tsx that ships in this package, so `codoptic exec ...` works after
// `npm link` or from `npx codoptic` without a build step.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'package.json'));
let tsxEntry;
try {
  tsxEntry = require.resolve('tsx');
} catch {
  console.error('codoptic: tsx is not installed. Run npm install in the Codoptic folder.');
  process.exit(2);
}
const child = spawn(process.execPath, ['--import', tsxEntry, path.join(root, 'scripts', 'codoptic.ts'), ...process.argv.slice(2)], {
  stdio: 'inherit',
  cwd: process.cwd(),
  // The installer finds its pinned lockfile from here, not from the project the command runs in.
  // tsx finds the `@/` alias from a tsconfig; from another folder it finds none, so name Codoptic's own.
  env: { ...process.env, CODOPTIC_APP_ROOT: root, TSX_TSCONFIG_PATH: path.join(root, 'tsconfig.json') },
});
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
