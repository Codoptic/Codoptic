import { existsSync } from 'node:fs';
/**
 * Repair tool arguments that arrive as strings where the schema asks for an array, object, number
 * or boolean. Several models (gpt-oss, some Llama and Qwen builds) JSON-encode nested arguments, so
 * `edits` arrives as the text "[{...}]" and the tool rejects a perfectly good edit. Parsing it
 * costs nothing and turns a wasted turn into a working call. Only a value that parses to the
 * expected type is replaced; anything else is passed through for the tool's own validation.
 */
type Schema = { properties?: Record<string, { type?: string | string[] }>; required?: string[] } | undefined;

function wanted(type: string | string[] | undefined): string[] {
  return Array.isArray(type) ? type : type ? [type] : [];
}

/**
 * Parse text a model meant as JSON, repairing the two near-misses seen in the bench (9 failed create_files calls in 90 runs):
 * a backslash JSON does not allow (a regex such as /\d+/ pasted into file content) is doubled, and anything after the first
 * complete value (a stray "," or ">") is dropped. Text that is cut off, or has an unescaped quote inside a string, is not
 * guessed at: it stays an error for the tool to report. Returns undefined when nothing parses.
 */
export function parseLooseJson(text: string, opts: { closeArray?: boolean } = {}): unknown {
  const attempt = (candidate: string): { value: unknown } | { at: number } | null => {
    try {
      return { value: JSON.parse(candidate) };
    } catch (error) {
      const at = /position (\d+)/.exec((error as Error).message)?.[1];
      return at === undefined ? null : { at: Number(at) };
    }
  };
  // Read left to right in pairs, so an escaped backslash ("\\\\") followed by a letter is not mistaken for a bad escape.
  const fixEscapes = (candidate: string) => candidate.replace(/\\([\s\S]?)/g, (pair, next: string) => (next && '"\\/bfnrtu'.includes(next) ? pair : `\\\\${next}`));
  // Raw line breaks and tabs inside a string are what strict JSON rejects and many models send (re-bench sys8): escaped,
  // they mean exactly what the model wrote.
  const escaped = escapeRawControls(text);
  const base = escaped === text ? [text, fixEscapes(text)] : [text, fixEscapes(text), escaped, fixEscapes(escaped)];
  // An object closed one brace early, with its last flags after the brace: [{"path": "a", "content": "x"}, "more": true}]
  // (re-bench sys10, twice). The pairs go back inside the object; tried only after the text as sent failed to parse.
  const regrouped = base.map((candidate) => regroupPairs(candidate)).filter((candidate, index) => candidate !== base[index]);
  // A bare quote inside a string (re-bench sys11: '...has 10 items."' then a line break and more text, in a 39,536-character
  // files value): a quote closes a string only where the JSON can go on after it, as jsonrepair reads it.
  // Quotes first, on the text as sent: until they are read, the line breaks after a bare quote look like text outside a string.
  // Flags put back inside their object first, so the quote reader sees "more" as a key.
  const tried = new Set([...base, ...regrouped]);
  // A comma left before a closing ']' or '}' (weak models end the last element with one). Only commas outside strings go, so
  // no string value changes. Tried before the stray-quote repairs, which read the text more loosely.
  const commaFree = stripTrailingCommas(text);
  const trailing = [commaFree, fixEscapes(commaFree)].filter((candidate, index, all) => candidate !== text && !tried.has(candidate) && all.indexOf(candidate) === index);
  for (const candidate of trailing) tried.add(candidate);
  const extra = [regroupPairs(text), text]
    .map((candidate) => escapeRawControls(escapeStrayQuotes(candidate)))
    .flatMap((candidate) => [candidate, fixEscapes(candidate)])
    .filter((candidate) => !tried.has(candidate));
  const candidates = [...base, ...regrouped, ...trailing, ...new Set(extra)];
  for (const candidate of candidates) {
    const first = attempt(candidate);
    if (first && 'value' in first) return first.value;
    // An array whose every element is complete but whose closing ']' never came (re-bench sys7: an 11,780-character
    // "files" string that ended '..."}', in a reply that finished normally). Nothing inside an element is guessed: only a
    // lone open array is closed, and never in a reply cut off at the output limit, where the missing ']' may stand for
    // elements that never arrived.
    if (opts.closeArray !== false && unclosedOuterArray(candidate)) {
      const closed = attempt(`${candidate}]`);
      if (closed && 'value' in closed) return closed.value;
    }
    // A value whose text stops inside its last string, in a reply that ended normally (re-bench sys10, twice: a files
    // string ending '...chosen from the body.\n' with no closing quote, brace or bracket). The tool call is all the model
    // sent, so the string is closed where it stops, and then whatever is still open. Never in a cut-off reply.
    if (opts.closeArray !== false) {
      const closed = closeOpenString(candidate);
      if (closed) {
        const repaired = attempt(closed);
        if (repaired && 'value' in repaired) return repaired.value;
      }
    }
  }
  // "Unexpected non-whitespace character after JSON at position N": the value before N is complete. Last of all: text
  // after a complete value may be flags that belong inside it, which the candidates above put back.
  for (const candidate of candidates) {
    const first = attempt(candidate);
    if (first && 'at' in first && first.at > 1 && /after JSON/i.test(String(safeMessage(candidate)))) {
      const second = attempt(candidate.slice(0, first.at));
      if (second && 'value' in second) return second.value;
    }
  }
  return undefined;
}

/** Removes each comma that is followed, outside any string, by a closing bracket or brace. String contents are copied as they are. */
function stripTrailingCommas(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      out += ch;
      if (ch === '\\') {
        out += text[i + 1] ?? '';
        i += 1;
      } else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === ',' && /^\s*[\]}]/.test(text.slice(i + 1))) continue;
    out += ch;
  }
  return out;
}

/**
 * Escapes each quote inside a string that the JSON could not go on after: a closing quote is followed by a colon (after
 * a key), a closing bracket or brace, the end, or a comma and then the next key or element.
 */
function escapeStrayQuotes(text: string): string {
  let out = '';
  let inString = false;
  let isKey = false;
  const stack: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (!inString) {
      if (ch === '"') {
        inString = true;
        // A string is a key when it opens inside an object, after '{' or ','.
        isKey = stack.at(-1) === '{' && /[{,]\s*$/.test(out);
      } else if (ch === '{' || ch === '[') stack.push(ch);
      else if (ch === '}' || ch === ']') stack.pop();
      out += ch;
      continue;
    }
    if (ch === '\\') {
      out += ch + (text[i + 1] ?? '');
      i += 1;
      continue;
    }
    if (ch === '"') {
      const rest = text.slice(i + 1);
      const closes = isKey ? /^\s*:/.test(rest) : /^\s*(?:$|[}\]]|,\s*(?:"[^"\\\n]{1,64}"\s*:|[{["\d-]|true|false|null))/.test(rest);
      if (closes) inString = false;
      out += closes ? ch : '\\"';
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * A `}` (or `}]`) followed by scalar key-value pairs and another `}` (or `}]`): the pairs belong inside the first object
 * (re-bench sys10 wrote '..."}, "more": true}]', sys11 '..."}], "more": true}]').
 */
const STRAY_CLOSE_BEFORE_PAIRS = /\}(\s*\])?((?:\s*,\s*"[\w-]+"\s*:\s*(?:true|false|null|-?\d+(?:\.\d+)?))+)\s*\}(\s*\])?/g;
const regroupPairs = (text: string) => text.replace(STRAY_CLOSE_BEFORE_PAIRS, (_all, arrayAfter: string | undefined, pairs: string, arrayEnd: string | undefined) => `${pairs}}${arrayAfter || arrayEnd ? ']' : ''}`);

/** Control characters inside JSON strings written as escapes; text outside strings is left as it is. */
function escapeRawControls(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (ch === '\\') {
        out += ch + (text[i + 1] ?? '');
        i += 1;
        continue;
      }
      if (ch === '"') inString = false;
      const code = ch.charCodeAt(0);
      if (code < 0x20) {
        out += ch === '\n' ? '\\n' : ch === '\r' ? '\\r' : ch === '\t' ? '\\t' : `\\u${code.toString(16).padStart(4, '0')}`;
        continue;
      }
    } else if (ch === '"') inString = true;
    out += ch;
  }
  return out;
}

/** True when the text opens one array, every bracket inside it is closed, and it ends outside any string. */
/**
 * The text with its open last string, and every bracket still open, closed. Only when that string is a "content" value
 * that stops at the end of a line: an open path or name, or text cut mid-line, is a guess and stays refused.
 */
function closeOpenString(text: string): string | null {
  if (!/^[[{]/.test(text)) return null;
  const stack: string[] = [];
  let inString = false;
  let opened = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      opened = i;
    } else if (ch === '[' || ch === '{') stack.push(ch);
    else if (ch === ']' || ch === '}') {
      if (stack.pop() === undefined) return null;
    }
  }
  if (!inString || !stack.length) return null;
  if (!/"content"\s*:\s*$/.test(text.slice(0, opened))) return null;
  if (!/(?:\n|\\n)$/.test(text)) return null;
  return `${text}"${stack.reverse().map((open) => (open === '[' ? ']' : '}')).join('')}`;
}

function unclosedOuterArray(text: string): boolean {
  if (!text.startsWith('[')) return false;
  const stack: string[] = [];
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '[' || ch === '{') stack.push(ch);
    else if (ch === ']' || ch === '}') {
      if (!stack.length) return false;
      stack.pop();
    }
  }
  return !inString && stack.length === 1 && stack[0] === '[' && /[}\]"]\s*$/.test(text);
}

function safeMessage(candidate: string): string {
  try {
    JSON.parse(candidate);
    return '';
  } catch (error) {
    return (error as Error).message;
  }
}

const bareName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Gives a name that differs from the schema's only in case or separators ("startline", "start_line") the schema's
 * spelling. It used to be dropped without a word: read_file then showed the top of the file, and the model read it as a
 * broken tool and spent turns on other ways in (re-bench nothink-dls-2, six reads).
 */
function nameToolInput(input: Record<string, unknown>, properties: Record<string, unknown>): Record<string, unknown> {
  const strays = Object.keys(input).filter((key) => !Object.hasOwn(properties, key));
  if (!strays.length) return input;
  const known = new Map<string, string | null>();
  // Two names of the schema that read the same without their separators: neither is guessed.
  for (const key of Object.keys(properties)) known.set(bareName(key), known.has(bareName(key)) ? null : key);
  const next = { ...input };
  for (const stray of strays) {
    const key = known.get(bareName(stray));
    if (!key || Object.hasOwn(next, key)) continue;
    next[key] = next[stray];
    delete next[stray];
  }
  return next;
}

/**
 * A required argument sent under a longer or shorter form of its own name: `id` for artifactId, `urls` for url, `edit` for edits.
 * Only when exactly one is missing its value and exactly one unknown name fits it, so nothing is guessed. A list of one becomes
 * the one, where one is wanted.
 */
function nameRequiredInput(input: Record<string, unknown>, properties: Record<string, { type?: string | string[] }>, required: readonly string[]): Record<string, unknown> {
  const strays = Object.keys(input).filter((key) => !Object.hasOwn(properties, key));
  if (!strays.length) return input;
  const next = { ...input };
  let changed = false;
  for (const name of required) {
    if (next[name] !== undefined) continue;
    const fits = strays.filter((stray) => Object.hasOwn(next, stray) && (bareName(name).includes(bareName(stray)) || bareName(stray).includes(bareName(name))));
    if (fits.length !== 1) continue;
    const wants = wanted(properties[name]?.type);
    let value = next[fits[0]!];
    if (wants.includes('string')) {
      const list = typeof value === 'string' && value.trim().startsWith('[') ? parseLooseJson(value.trim()) : value;
      if (Array.isArray(list)) {
        if (list.length !== 1) continue;
        value = list[0];
      }
      if (typeof value !== 'string') continue;
    } else if (!wants.includes('array')) continue;
    next[name] = value;
    delete next[fits[0]!];
    changed = true;
  }
  return changed ? next : input;
}

export function coerceToolInput(input: Record<string, unknown> | undefined, schema: Schema, opts: { cutOff?: boolean } = {}): Record<string, unknown> {
  if (!input || typeof input !== 'object' || !schema?.properties) return input ?? {};
  const named = nameRequiredInput(nameToolInput(input, schema.properties), schema.properties, schema.required ?? []);
  let changed = named !== input;
  input = named;
  const next: Record<string, unknown> = { ...input };
  for (const [key, value] of Object.entries(input)) {
    if (typeof value !== 'string') continue;
    const types = wanted(schema.properties[key]?.type);
    if (!types.length || types.includes('string')) continue;
    const text = value.trim();
    if (types.includes('array') || types.includes('object')) {
      if (!/^[[{]/.test(text)) continue;
      // Not valid even after the repairs in parseLooseJson: left for the tool to report.
      // Trimmed at the start only: a trailing line break says whether an unclosed content string stopped at a line's end.
      const parsed = parseLooseJson(value.trimStart(), { closeArray: !opts.cutOff });
      const isArray = Array.isArray(parsed);
      if ((isArray && types.includes('array')) || (!isArray && parsed && typeof parsed === 'object' && types.includes('object'))) {
        next[key] = parsed;
        changed = true;
      }
    } else if (types.includes('number') || types.includes('integer')) {
      if (text !== '' && Number.isFinite(Number(text))) {
        next[key] = Number(text);
        changed = true;
      }
    } else if (types.includes('boolean') && /^(true|false)$/i.test(text)) {
      next[key] = text.toLowerCase() === 'true';
      changed = true;
    }
  }
  return changed ? next : input;
}

const PATH_KEYS = new Set(['path', 'cwd', 'file', 'dir', 'directory']);
// Roots models invent from their training sandboxes (SWE-bench /testbed, OpenAI /mnt/data, "/workspace").
const INVENTED_ROOT = /^\/(?:workspace|repo|app|project|testbed|mnt\/data|mnt\/user-data)(?=\/|$)/;

/** One path argument made relative to the project root: its own absolute root, or an invented sandbox root, is stripped. */
export function rebasePath(value: string, root: string): string {
  const trimmed = value.trim();
  if (!trimmed.startsWith('/')) return value;
  const base = root.replace(/\/+$/, '');
  if (trimmed === base) return '.';
  if (trimmed.startsWith(`${base}/`)) return trimmed.slice(base.length + 1);
  const stripped = trimmed.replace(INVENTED_ROOT, '').replace(/^\/+/, '');
  if (INVENTED_ROOT.test(trimmed)) return stripped || '.';
  // "/home/user/<project>/src/x.ts": the model guessed where the project lives. Keep what follows
  // the project's own folder name.
  const name = base.split('/').pop();
  const marker = name ? `/${name}/` : '';
  const at = marker ? trimmed.lastIndexOf(marker) : -1;
  // A path that exists on this machine is a real file, not a guess: it is left alone (audit L4). Only a path that does
  // not exist is taken to be a guessed location inside the project.
  if (at >= 0 && !existsSync(trimmed)) return trimmed.slice(at + marker.length) || '.';
  if (marker && trimmed.endsWith(`/${name}`)) return '.';
  return value;
}

/** `cd /workspace && ...` with a sandbox root that is not on this machine: the project root is meant. */
function rebaseCommand(command: string, root: string): string {
  return command.replace(/^(\s*cd\s+)(["']?)(\/[^\s"';&|]+)\2(?=\s*(?:&&|;|$))/, (whole, cd: string, _quote: string, dir: string) => {
    if (!INVENTED_ROOT.test(dir) || existsSync(dir)) return whole;
    const base = root.replace(/\/+$/, '');
    let rest = dir.replace(INVENTED_ROOT, '');
    // "/workspace/<project>" is the project itself, unless it really holds a folder of its own name.
    const own = `/${base.split('/').pop()}`;
    if ((rest === own || rest.startsWith(`${own}/`)) && !existsSync(base + own)) rest = rest.slice(own.length);
    const target = `${base}${rest}`;
    return `${cd}'${target.replace(/'/g, `'\\''`)}'`;
  });
}

/**
 * Make path-like tool arguments relative to the project root (also inside edits[] and files[]).
 * Models assume "/workspace" or paste the absolute path they saw; both used to fail with "not
 * found or outside the project" and cost several turns before the model found the real layout.
 */
export function rebaseToolPaths(input: Record<string, unknown>, root: string): Record<string, unknown> {
  let changed = false;
  const visit = (value: unknown, key?: string): unknown => {
    if (typeof value === 'string') {
      if (key === 'command') {
        const next = rebaseCommand(value, root);
        if (next !== value) changed = true;
        return next;
      }
      if (key && PATH_KEYS.has(key)) {
        const next = rebasePath(value, root);
        if (next !== value) changed = true;
        return next;
      }
      return value;
    }
    if (Array.isArray(value)) return value.map((item) => (item && typeof item === 'object' ? visit(item) : item));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, visit(v, k)]));
    }
    return value;
  };
  const out = visit(input) as Record<string, unknown>;
  return changed ? out : input;
}

const pick = (input: Record<string, unknown>, ...keys: string[]): unknown => {
  for (const key of keys) if (input[key] !== undefined) return input[key];
  return undefined;
};

/** The names a foreign write call may carry its file text under. "file_text" is the name of the create command in Anthropic's editor tool. */
const CONTENT_KEYS = ['content', 'contents', 'text', 'body', 'file_text', 'fileText'] as const;
const FOREIGN_WRITE_TOOLS = new Set(['write', 'write_file', 'create_file']);

/**
 * Why a foreign write call must not run, or null. Without any content argument the file would be created empty (or
 * blanked) while the reply says it was written, so the call is refused and nothing is written.
 */
export function foreignWriteRefusal(name: string, input: Record<string, unknown>): string | null {
  if (!FOREIGN_WRITE_TOOLS.has(name.toLowerCase().replace(/[-\s]/g, '_'))) return null;
  const text = pick(input, ...CONTENT_KEYS);
  if (text !== undefined && text !== null) return null;
  return `${name} needs the file's text in "content" (the file was not written). Send the full text as the content argument, or use create_files with {path, content, reason}.`;
}

/**
 * Map tool calls written for another agent's tool set onto ours. Models trained on Claude Code and
 * OpenCode call `write`, `bash`, `Read`, `Edit` or `Grep` from habit, and a flat `{path, content}`
 * sent to create_files is the same mistake. Each of these used to cost a turn ("Unknown tool").
 * Names that are ours, or that are not recognised, pass through unchanged.
 */
export function mapForeignToolCall(name: string, input: Record<string, unknown>): { name: string; input: Record<string, unknown> } {
  const key = name.toLowerCase().replace(/[-\s]/g, '_');
  const path = pick(input, 'path', 'file_path', 'filePath', 'file', 'filename');
  // Left out here, "replace every one" came back as "matched 8 times": three turns of a run went on it (26 Dec 2026).
  const all = pick(input, 'replaceAll', 'replace_all');
  const everywhere = all === undefined ? {} : { replaceAll: all };
  // Saved output has tools of its own; a file tool pointed at it means those.
  if (typeof path === 'string' && path.startsWith('artifact:')) {
    if (key === 'read_file') return { name: 'read_artifact', input: { artifactId: path, startLine: input.startLine, endLine: input.endLine } };
    if (key === 'search_text' || key === 'grep') return { name: 'grep_artifact', input: { artifactId: path, pattern: pick(input, 'query', 'pattern', 'regex') } };
  }
  switch (key) {
    case 'write':
    case 'write_file':
    case 'create_file':
      return { name: 'create_files', input: { files: [{ path, content: pick(input, ...CONTENT_KEYS), reason: input.reason }] } };
    case 'create_files':
      if (input.files === undefined && path !== undefined) {
        return { name, input: { files: [{ path, content: pick(input, ...CONTENT_KEYS), reason: input.reason, append: input.append, more: input.more }] } };
      }
      return { name, input };
    case 'edit_file': {
      // A single edit sent flat, without the edits array. Mapped only with both search and replace: a missing replace
      // read as '' would delete the matched text.
      const search = pick(input, 'old_string', 'oldString', 'search', 'old_str', 'old');
      const replace = pick(input, 'new_string', 'newString', 'replace', 'new_str', 'new');
      if (input.edits === undefined && path !== undefined && search !== undefined && replace !== undefined) {
        return { name, input: { edits: [{ path, search, replace, reason: input.reason ?? 'Code edit', ...everywhere }] } };
      }
      return { name, input };
    }
    case 'bash':
    case 'shell':
    case 'run_shell_command':
    case 'execute_command':
      return { name: 'run_command', input: { ...input, command: pick(input, 'command', 'cmd', 'script') } };
    case 'read':
    case 'view':
    case 'cat':
      return { name: 'read_file', input: { ...input, path } };
    case 'edit':
    case 'str_replace':
    case 'str_replace_editor':
    case 'replace': {
      if (Array.isArray(input.edits)) return { name: 'edit_file', input };
      const search = pick(input, 'old_string', 'old_str', 'oldString', 'search');
      const replace = pick(input, 'new_string', 'new_str', 'newString', 'replace');
      return { name: 'edit_file', input: { edits: [{ path, search: search ?? '', replace: replace ?? '', reason: input.reason ?? 'Code edit', ...everywhere }] } };
    }
    case 'grep':
    case 'search':
    case 'rg':
      return { name: 'search_text', input: { ...input, query: pick(input, 'query', 'pattern', 'regex') } };
    case 'ls':
    case 'list':
    case 'list_dir':
    case 'list_directory':
      return { name: 'list_files', input: { ...input, path: path ?? '.' } };
    // Ours by name, but what was sent belongs to its neighbour: a file is searched or read, and a whole list is written.
    case 'grep_artifact':
    case 'read_artifact': {
      if (pick(input, 'artifactId', 'artifact_id', 'id') !== undefined || path === undefined) return { name, input };
      return key === 'read_artifact' ? { name: 'read_file', input: { ...input, path } } : { name: 'search_text', input: { ...input, path, query: pick(input, 'query', 'pattern', 'regex'), mode: 'content' } };
    }
    case 'notebookedit':
    case 'notebook_edit': {
      const notebook = pick(input, 'path', 'notebook_path', 'file_path', 'filePath');
      return {
        name: 'edit_notebook',
        input: {
          path: notebook,
          do: pick(input, 'do', 'edit_mode', 'editMode') ?? 'replace',
          cell: pick(input, 'cell', 'cell_number', 'cellNumber', 'cell_idx'),
          cell_id: pick(input, 'cell_id', 'cellId'),
          source: pick(input, 'source', 'new_source', 'newSource'),
          cellType: pick(input, 'cellType', 'cell_type'),
        },
      };
    }
    case 'todo_update':
      return input.id === undefined && input.todos !== undefined ? { name: 'todo_write', input } : { name, input };
    case 'todowrite':
    case 'todo':
      return { name: 'todo_write', input };
    default:
      return { name, input };
  }
}
