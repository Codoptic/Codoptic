// Serves the code editor from this app: copies the installed Monaco into public/monaco. Without it the editor wrapper
// fetches a different Monaco version from a public CDN each time the page loads.
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function copyMonaco(root = join(dirname(fileURLToPath(import.meta.url)), '..')) {
  const source = join(root, 'node_modules', 'monaco-editor');
  const target = join(root, 'public', 'monaco');
  const { version } = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
  const stamp = join(target, 'version');
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === version) return;
  rmSync(target, { recursive: true, force: true });
  cpSync(join(source, 'min', 'vs'), join(target, 'vs'), { recursive: true });
  writeFileSync(stamp, version);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) copyMonaco();
