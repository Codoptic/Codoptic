/**
 * The `[mcp_servers]` tables of a Codex `config.toml` (audit F4). A small reader for that one table and the values a server
 * needs: strings, booleans, numbers, lists of strings and inline tables. Other tables are skipped. The result is the same shape
 * as a Claude `mcpServers` entry, so it goes through the same checks (parseMcpConfig) and the same approval.
 */

type Json = string | number | boolean | Json[] | { [key: string]: Json };

/** A table with no prototype: a key such as `__proto__` in the file is then a plain key, and never reaches other objects. */
const newTable = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;

/** Lines a value may run over, as a list written one item to a line does. */
const MAX_VALUE_LINES = 200;

export type CodexToml = { ok: true; mcpServers: Record<string, Json> } | { ok: false; reason: string };

/** Removes a comment that is outside a string. */
function stripComment(line: string): string {
  let quote = '';
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quote) {
      if (char === quote && !(quote === '"' && line[index - 1] === '\\')) quote = '';
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '#') return line.slice(0, index);
  }
  return line;
}

/** Reads one TOML value from the start of `text`, returning it and the text after it. Null when it is not a value this reader knows. */
function readValue(text: string): { value: Json; rest: string } | null {
  const source = text.trimStart();
  if (source.startsWith('"')) {
    const match = /^"(?:[^"\\]|\\.)*"/.exec(source);
    if (!match) return null;
    try {
      return { value: JSON.parse(match[0]) as string, rest: source.slice(match[0].length) };
    } catch {
      return null;
    }
  }
  if (source.startsWith("'")) {
    const end = source.indexOf("'", 1);
    if (end < 0) return null;
    return { value: source.slice(1, end), rest: source.slice(end + 1) };
  }
  if (source.startsWith('[')) {
    const items: Json[] = [];
    let rest = source.slice(1).trimStart();
    while (!rest.startsWith(']')) {
      const item = readValue(rest);
      if (!item) return null;
      items.push(item.value);
      rest = item.rest.trimStart();
      if (rest.startsWith(',')) rest = rest.slice(1).trimStart();
      else if (!rest.startsWith(']')) return null;
    }
    return { value: items, rest: rest.slice(1) };
  }
  if (source.startsWith('{')) {
    const table = newTable<Json>();
    let rest = source.slice(1).trimStart();
    while (!rest.startsWith('}')) {
      const key = /^([A-Za-z0-9_-]+|"[^"]*")\s*=\s*/.exec(rest);
      if (!key) return null;
      const name = key[1]!.replace(/^"|"$/g, '');
      const value = readValue(rest.slice(key[0].length));
      if (!value) return null;
      table[name] = value.value;
      rest = value.rest.trimStart();
      if (rest.startsWith(',')) rest = rest.slice(1).trimStart();
      else if (!rest.startsWith('}')) return null;
    }
    return { value: table, rest: rest.slice(1) };
  }
  const word = /^(true|false|-?\d+)/.exec(source);
  if (!word) return null;
  return { value: word[1] === 'true' ? true : word[1] === 'false' ? false : Number(word[1]), rest: source.slice(word[1]!.length) };
}

/** The table a header names, as a list of key parts: `[mcp_servers.docs.env]` is ["mcp_servers", "docs", "env"]. */
function headerParts(header: string): string[] | null {
  const parts: string[] = [];
  const pattern = /\s*("[^"]*"|[A-Za-z0-9_-]+)\s*(\.|$)/y;
  let rest = header.trim();
  while (rest.length) {
    pattern.lastIndex = 0;
    const match = pattern.exec(rest);
    if (!match) return null;
    parts.push(match[1]!.replace(/^"|"$/g, ''));
    rest = rest.slice(match[0].length);
    if (match[2] === '') break;
  }
  return parts.length ? parts : null;
}

export function parseCodexMcpServers(text: string): CodexToml {
  const servers = newTable<Record<string, Json>>();
  // Null until a [mcp_servers] table starts: Codex's own settings come first in the file and are not read.
  let table: string[] | null = null;
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = stripComment(lines[index] ?? '').trim();
    if (!line) continue;
    if (line.startsWith('[[')) {
      table = null;
      continue;
    }
    if (line.startsWith('[')) {
      const parts = headerParts(line.slice(1, line.lastIndexOf(']')));
      table = parts && parts[0] === 'mcp_servers' && parts.length >= 2 ? parts : null;
      if (table) servers[table[1]!] ??= newTable<Json>();
      continue;
    }
    if (!table) continue;
    const match = /^([A-Za-z0-9_-]+|"[^"]*")\s*=\s*(.*)$/.exec(line);
    if (!match) return { ok: false, reason: `line ${index + 1} is not a setting this reader knows` };
    const key = match[1]!.replace(/^"|"$/g, '');
    const at = index + 1;
    let source = match[2]!;
    let parsed = readValue(source);
    // A list may go on over the next lines.
    while (!parsed && source.startsWith('[') && index + 1 < lines.length && index + 1 - at < MAX_VALUE_LINES) {
      index += 1;
      source += ` ${stripComment(lines[index] ?? '').trim()}`;
      parsed = readValue(source);
    }
    // The line is named by its number: its text may hold a key.
    if (!parsed || parsed.rest.trim() !== '') return { ok: false, reason: `line ${at} has a value this reader does not read` };
    const name = table[1]!;
    const server = (servers[name] ??= newTable<Json>());
    if (table.length === 2) server[key] = parsed.value;
    else if (table.length === 3 && (table[2] === 'env' || table[2] === 'http_headers')) {
      server[table[2] === 'env' ? 'env' : 'headers'] = { ...((server[table[2] === 'env' ? 'env' : 'headers'] as Record<string, Json>) ?? {}), [key]: parsed.value };
    }
  }
  // Codex's bearer token is named by the variable that holds it: the header is `Authorization: Bearer ${VAR}`.
  const out = newTable<Json>();
  for (const [name, server] of Object.entries(servers)) {
    const next: Record<string, Json> = { ...server };
    if (typeof server.bearer_token_env_var === 'string') {
      next.headers = { ...((server.headers as Record<string, Json>) ?? {}), Authorization: `Bearer \${${server.bearer_token_env_var}}` };
    }
    delete next.bearer_token_env_var;
    if (server.enabled === false) next.disabled = true;
    delete next.enabled;
    if (typeof next.url === 'string' || typeof next.command === 'string') out[name] = next;
  }
  return { ok: true, mcpServers: out };
}
