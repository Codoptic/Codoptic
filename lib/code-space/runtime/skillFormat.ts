/**
 * SKILL.md parsing for skills loaded from disk (skills.md audit, R6 and group A).
 *
 * This is a deliberately small YAML subset, not a YAML parser. It accepts `key: value` pairs, quoted strings, and a
 * description that runs over several indented lines (folded into one). What is indented under any other key is ignored
 * with that key. It refuses anchors, aliases, tags, duplicate keys, and flow collections anywhere but `allowed-tools`,
 * which is recorded and never grants anything.
 */

export const SKILL_NAME_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
/** What a skill, command or agent is called by. One from a pack has the pack in front, as in Claude: `liam-skills:qa-tester`. */
export const CALL_NAME = '[a-z][a-z0-9-]{0,63}(?::[a-z][a-z0-9-]{0,63})?';
export const CALL_NAME_PATTERN = new RegExp(`^${CALL_NAME}$`);
export const MAX_SKILL_FILE_BYTES = 64 * 1024;
export const MAX_FRONTMATTER_BYTES = 32 * 1024;
export const MAX_SKILL_DESCRIPTION_CHARS = 1024;
export const INDEX_DESCRIPTION_CHARS = 160;

/** A skill loaded from a folder on disk. `path` is the display path, relative to the project or the user's home. */
export interface DiskSkill {
  id: string;
  origin: 'project' | 'user';
  description: string;
  body: string;
  path: string;
  /** All it says about itself, for finding it by what is asked. `description` is the short line that is listed. */
  about?: string;
  /** Only the person may call for it (`disable-model-invocation`): it is not offered to the model. */
  personOnly?: boolean;
  /** Not for the / list (`user-invocable: false`). */
  modelOnly?: boolean;
  argumentHint?: string;
  /** The skill's own folder, absolute. Its other files may be read (read only), never the folders beside it. */
  folder?: string;
}

/** Plain scalars that YAML would read as something other than a string. */
const YAML_RESERVED = new Set(['true', 'false', 'null', 'yes', 'no', 'on', 'off', 'y', 'n', '~']);

export type ParsedSkill =
  | { ok: true; name: string; description: string; about: string; body: string; ignoredKeys: string[]; personOnly?: boolean; modelOnly?: boolean; argumentHint?: string; wants: string[] }
  | { ok: false; reason: string };

function fail(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

/** Removes a surrounding pair of matching quotes. Returns null when the quotes or escapes are ambiguous. */
function unquote(value: string): string | null {
  const quote = value[0];
  if ((quote !== '"' && quote !== "'") || value.length < 2 || value[value.length - 1] !== quote) return value;
  const inner = value.slice(1, -1);
  if (quote === "'") return /(?<!')'(?:'')*(?!')/.test(inner) ? null : inner.replace(/''/g, "'");
  try {
    return String(JSON.parse(value));
  } catch {
    return null;
  }
}

/** Settings that say how to run a skill. They are passed on to the model in words; none of them grants anything. */
const RUN_SETTINGS = ['context', 'agent', 'model', 'effort', 'allowed-tools', 'disallowed-tools'];

export function parseSkillDocument(text: string): ParsedSkill {
  const normalised = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalised.split('\n');
  if (lines[0]?.trimEnd() !== '---') return fail('missing frontmatter: the file must start with a --- line');
  const close = lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---');
  if (close < 0) return fail('frontmatter is not closed by a --- line');

  const frontLines = lines.slice(1, close);
  if (Buffer.byteLength(frontLines.join('\n'), 'utf8') > MAX_FRONTMATTER_BYTES) {
    return fail(`frontmatter is larger than ${MAX_FRONTMATTER_BYTES} bytes`);
  }

  const values = new Map<string, string>();
  const ignoredKeys: string[] = [];
  for (let index = 0; index < frontLines.length; index += 1) {
    const line = frontLines[index]!;
    if (line.trim() === '' || line.startsWith('#')) continue;
    if (/^\s/.test(line)) return fail('an indented line belongs to no key');
    const match = /^([A-Za-z][\w-]*):(?:\s+(.*))?$/.exec(line);
    if (!match) return fail(`unsupported frontmatter line: ${line.slice(0, 40)}`);
    const key = match[1] ?? '';
    if (values.has(key)) return fail(`duplicate frontmatter key: ${key}`);
    let raw = (match[2] ?? '').trim();
    const under: string[] = [];
    while (index + 1 < frontLines.length && (/^\s+\S/.test(frontLines[index + 1]!) || frontLines[index + 1]!.trim() === '')) under.push(frontLines[(index += 1)]!.trim());
    if (under.some(Boolean)) {
      if (key === 'name') return fail('the name must be on one line');
      if (key === 'description') raw = [/^[>|][+-]?\d?$/.test(raw) ? '' : raw, ...under].filter(Boolean).join(' ');
      else if (key === 'allowed-tools' && under.every((item) => item === '' || /^-\s+\S/.test(item))) {
        // A block list (`- Read`) reads as the same comma list as the one-line form.
        raw = under
          .filter(Boolean)
          .map((item) => item.replace(/^-\s+/, '').replace(/^(["'])(.*)\1$/, '$2').trim())
          .join(', ');
      } else {
        ignoredKeys.push(key);
        values.set(key, '');
        continue;
      }
    }
    // Only the name and the description are read as they stand. What another agent keeps under other keys is no reason to refuse the skill.
    const read = key === 'name' || key === 'description' || key === 'when_to_use';
    if (/^[&*!]/.test(raw)) return fail(`anchors, aliases and tags are not allowed (${key})`);
    if (raw.startsWith('[') || raw.startsWith('{')) {
      if (!read) {
        ignoredKeys.push(key);
        values.set(key, raw);
        continue;
      }
      return fail(`flow collections are not allowed for ${key}`);
    }
    // YAML ends a plain value at ` #`.
    const value = unquote(/^["']/.test(raw) ? raw : raw.replace(/\s+#.*$/, ''));
    if (value === null && !read) {
      ignoredKeys.push(key);
      values.set(key, '');
      continue;
    }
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

  return {
    ok: true,
    name,
    description: description.trim().slice(0, MAX_SKILL_DESCRIPTION_CHARS),
    about: [description, values.get('when_to_use')].filter(Boolean).join(' ').trim().slice(0, 2 * MAX_SKILL_DESCRIPTION_CHARS),
    ...(values.get('disable-model-invocation') === 'true' ? { personOnly: true } : {}),
    ...(values.get('user-invocable') === 'false' ? { modelOnly: true } : {}),
    ...(values.get('argument-hint') ? { argumentHint: indexDescription(values.get('argument-hint')!).slice(0, 80) } : {}),
    wants: RUN_SETTINGS.filter((key) => values.get(key)).map((key) => `${key}: ${values.get(key)!.slice(0, 200)}`),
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
