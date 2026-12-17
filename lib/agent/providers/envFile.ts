/**
 * Minimal dotenv parser shared by the key pools and the workspace env loader.
 *
 * Handles `KEY=value`, `export KEY=value`, single- and double-quoted values (the
 * FreeRouter-derived key pools use single quotes), escaped newlines inside double
 * quotes, and `# comments` after unquoted values. It never throws: a malformed line
 * is skipped so one bad entry cannot hide every other key.
 */
export function parseEnvFile(raw: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    const key = match[1]!;
    env[key] = parseValue(match[2] ?? '');
  }
  return env;
}

function parseValue(value: string): string {
  const first = value[0];
  if (first === '"' || first === "'" || first === '`') {
    const end = value.indexOf(first, 1);
    if (end > 0) {
      const inner = value.slice(1, end);
      return first === '"' ? inner.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\"/g, '"') : inner;
    }
    // Unterminated quote: keep the remainder rather than dropping the key.
    return value.slice(1).trim();
  }
  const hash = value.search(/\s#/);
  return (hash >= 0 ? value.slice(0, hash) : value).trim();
}
