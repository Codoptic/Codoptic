/**
 * The project's own commands and top-level file names, for the card's model (V2_J point 1a): package.json scripts, Makefile targets
 * and the names of the files at the top. They are data the model reads, never instructions, and capped so a big project stays short.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const MAX_CHARS = 1_500;
const SKIP = new Set(['node_modules', 'target', 'dist', 'build', 'coverage']);

export function projectFacts(root: string): string {
  const lines: string[] = [];
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown> };
    for (const [name, command] of Object.entries(pkg.scripts ?? {})) lines.push(`npm script ${name}: ${String(command)}`);
  } catch {
    // No package.json: nothing to list.
  }
  try {
    const make = readFileSync(path.join(root, 'Makefile'), 'utf8');
    for (const match of make.matchAll(/^([A-Za-z0-9_.-]+):(?!=)/gm)) lines.push(`make ${match[1]}`);
  } catch {
    // No Makefile.
  }
  try {
    const names = readdirSync(root, { withFileTypes: true }).filter((entry) => !entry.name.startsWith('.') && !SKIP.has(entry.name)).map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name)).sort();
    lines.push(`top-level files: ${names.slice(0, 60).join(', ')}`);
  } catch {
    // Unreadable folder: no file names.
  }
  return lines.join('\n').slice(0, MAX_CHARS);
}
