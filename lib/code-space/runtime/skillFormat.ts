/**
 * SKILL.md parsing for skills loaded from disk (skills.md audit, R6 and group A).
 *
 * This is a deliberately small YAML subset, not a YAML parser. It accepts single-line `key: value` pairs, quoted
 * strings without escapes, and ignores unknown keys. It refuses anchors, aliases, tags, duplicate keys, indented
 * continuation lines and flow collections anywhere but `allowed-tools`, which is recorded and never grants anything.
 */

export const SKILL_NAME_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
export const MAX_SKILL_FILE_BYTES = 64 * 1024;
export const MAX_FRONTMATTER_BYTES = 8 * 1024;
export const MAX_SKILL_DESCRIPTION_CHARS = 1024;
export const INDEX_DESCRIPTION_CHARS = 160;

/** A skill loaded from a folder on disk. `path` is the display path, relative to the project or the user's home. */
export interface DiskSkill {
  id: string;
  origin: 'project' | 'user';
  description: string;
  body: string;
  path: string;
}

/** Plain scalars that YAML would read as something other than a string. */
const YAML_RESERVED = new Set(['true', 'false', 'null', 'yes', 'no', 'on', 'off', 'y', 'n', '~']);

export type ParsedSkill =
  | { ok: true; name: string; description: string; body: string; ignoredKeys: string[] }
  | { ok: false; reason: string };

function fail(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

/** Removes a surrounding pair of matching quotes. Returns null when the quotes or escapes are ambiguous. */
function unquote(value: string): string | null {
  const quote = value[0];
  if ((quote !== '"' && quote !== "'") || value.length < 2 || value[value.length - 1] !== quote) return value;
  const inner = value.slice(1, -1);
  if (inner.includes('\\') || inner.includes(quote)) return null;
  return inner;
}

export function parseSkillDocument(text: string): ParsedSkill {
  const normalised = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalised.split('\n');
  if (lines[0] !== '---') return fail('missing frontmatter: the file must start with a --- line');
  const close = lines.indexOf('---', 1);
  if (close < 0) return fail('frontmatter is not closed by a --- line');

  const frontLines = lines.slice(1, close);
  if (Buffer.byteLength(frontLines.join('\n'), 'utf8') > MAX_FRONTMATTER_BYTES) {
    return fail(`frontmatter is larger than ${MAX_FRONTMATTER_BYTES} bytes`);
  }

  const values = new Map<string, string>();
  const ignoredKeys: string[] = [];
  for (const line of frontLines) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    if (/^\s/.test(line)) return fail('indented continuation lines are not supported in frontmatter');
    const match = /^([a-z][a-z-]*):(?:\s+(.*))?$/.exec(line);
    if (!match) return fail(`unsupported frontmatter line: ${line.slice(0, 40)}`);
    const key = match[1] ?? '';
    if (values.has(key)) return fail(`duplicate frontmatter key: ${key}`);
    const raw = (match[2] ?? '').trim();
    if (/^[&*!]/.test(raw)) return fail(`anchors, aliases and tags are not allowed (${key})`);
    if (raw.startsWith('[') || raw.startsWith('{')) {
      if (key === 'allowed-tools') {
        ignoredKeys.push(key);
        values.set(key, raw);
        continue;
      }
      return fail(`flow collections are not allowed for ${key}`);
    }
    const value = unquote(raw);
    if (value === null) return fail(`quoted value for ${key} contains an escape or quote character`);
    values.set(key, value);
  }

  for (const key of values.keys()) {
    if (key !== 'name' && key !== 'description' && !ignoredKeys.includes(key)) ignoredKeys.push(key);
  }

  const name = values.get('name');
  if (name === undefined) return fail('frontmatter has no name');
  if (YAML_RESERVED.has(name.toLowerCase()) || !SKILL_NAME_PATTERN.test(name)) {
    return fail(`name "${name.slice(0, 80)}" must be 1 to 64 lowercase letters, digits or hyphens, starting with a letter`);
  }

  const description = values.get('description');
  if (description === undefined || description.trim() === '') return fail('frontmatter has no description');
  if (description.length > MAX_SKILL_DESCRIPTION_CHARS) {
    return fail(`description is longer than ${MAX_SKILL_DESCRIPTION_CHARS} characters`);
  }

  return {
    ok: true,
    name,
    description: description.trim(),
    body: lines.slice(close + 1).join('\n'),
    ignoredKeys,
  };
}

/** One line of text for the skill index: no control characters, no leading heading marks, at most 160 characters. */
export function indexDescription(description: string): string {
  const flat = description
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[#\s]+/, '')
    .trim();
  return flat.length > INDEX_DESCRIPTION_CHARS ? `${flat.slice(0, INDEX_DESCRIPTION_CHARS - 3)}...` : flat;
}
