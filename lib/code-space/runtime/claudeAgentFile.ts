/**
 * Claude Code's tool names and the Codoptic tools that do the same job. A name with a limit, such as Bash(git:*), has no
 * equivalent here: Codoptic cannot keep the limit, so the tool is left out rather than granted whole.
 */
const CLAUDE_TOOL_EQUIVALENTS = new Map<string, string[]>([
  ['Read', ['read_file']],
  ['Grep', ['search_text']],
  ['Glob', ['glob']],
  ['LS', ['list_files']],
  ['Edit', ['edit_file']],
  ['MultiEdit', ['edit_file']],
  ['Write', ['create_files']],
  ['Bash', ['run_command']],
  ['WebSearch', ['web_search']],
  ['WebFetch', ['fetch_url']],
  ['TodoWrite', ['todo_write']],
]);
const CODOPTIC_WRITE_TOOLS = new Set(['edit_file', 'create_files', 'run_command']);
/** Claude Code's model aliases. Codoptic has no such names, so the helper uses the run's own model instead. */
const CLAUDE_MODEL_ALIASES = new Set(['sonnet', 'opus', 'haiku', 'inherit']);

function unquoteValue(value: string): string {
  const quote = value[0];
  return (quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote) ? value.slice(1, -1) : value;
}

/** Splits a tools value on commas that are not inside a limit such as Bash(git:*, npm:*). */
function splitToolNames(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of text) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts.map((part) => unquoteValue(part.trim())).filter(Boolean);
}

/**
 * Rewrites a Claude Code agent's frontmatter so Codoptic can read it: its tools become Codoptic tool names (or none), and a
 * Claude model alias is dropped. An agent is never given more than its tools allowed: a tool with no equivalent is left out and
 * named in the notes, and an agent with no equivalent at all gets no tools. Files without a tools list are returned unchanged.
 */
export function convertClaudeAgentFile(text: string): { text: string; notes: string[] } {
  const normalised = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!normalised.startsWith('---\n')) return { text, notes: [] };
  const lines = normalised.split('\n');
  const close = lines.indexOf('---', 1);
  if (close < 0) return { text, notes: [] };
  const out: string[] = [lines[0] as string];
  const notes: string[] = [];
  let rewritten = false;
  for (let index = 1; index < close; index += 1) {
    const line = lines[index] ?? '';
    const tools = /^tools:\s*(.*)$/.exec(line);
    if (tools) {
      // Either inline ("tools: Read, Grep" or "[Read, Grep]") or a block list of "  - Read" lines below it.
      let names: string[];
      const inline = (tools[1] ?? '').trim();
      if (inline) {
        names = splitToolNames(inline.replace(/^\[/, '').replace(/\]$/, ''));
      } else {
        names = [];
        while (index + 1 < close) {
          const item = /^\s+-\s*(.*)$/.exec(lines[index + 1] ?? '');
          if (!item) break;
          names.push(unquoteValue((item[1] ?? '').trim()));
          index += 1;
        }
      }
      const mapped: string[] = [];
      const pairs: string[] = [];
      const left: string[] = [];
      for (const name of names) {
        const equivalents = /^[A-Za-z]+$/.test(name) ? CLAUDE_TOOL_EQUIVALENTS.get(name) : undefined;
        if (!equivalents) {
          left.push(name);
          continue;
        }
        pairs.push(`${name} to ${equivalents.join(', ')}`);
        for (const equivalent of equivalents) if (!mapped.includes(equivalent)) mapped.push(equivalent);
      }
      out.push(`tools: ${mapped.length ? mapped.join(', ') : 'none'}`);
      rewritten = true;
      if (pairs.length) notes.push(`Tools mapped to Codoptic: ${pairs.join('; ')}.`);
      if (left.length) notes.push(`Left out, with no Codoptic equivalent: ${left.join(', ')}.`);
      if (!mapped.length) notes.push('None of its tools has a Codoptic equivalent, so it is imported with no tools: it can only report back. Give it tools by hand if it needs them.');
      else if (!mapped.some((tool) => CODOPTIC_WRITE_TOOLS.has(tool))) notes.push('Imported read-only.');
      else notes.push('It can change files only in its own worktree, and its changes come back on a branch.');
      continue;
    }
    const denied = /^disallowedTools:\s*(\S.*)$/.exec(line);
    if (denied) {
      const names = splitToolNames(denied[1]!.replace(/^\[/, '').replace(/\]$/, '')).flatMap((name) => CLAUDE_TOOL_EQUIVALENTS.get(name.replace(/\(.*$/, '')) ?? []);
      if (names.length) out.push(`disallowed-tools: ${[...new Set(names)].join(', ')}`);
      rewritten = true;
      continue;
    }
    const model = /^model:\s*(.*)$/.exec(line);
    if (model && CLAUDE_MODEL_ALIASES.has(unquoteValue((model[1] ?? '').trim()))) {
      notes.push(`Model "${unquoteValue((model[1] ?? '').trim())}" is a Claude model name, so the helper uses the run's model.`);
      continue;
    }
    out.push(line);
  }
  if (!rewritten && notes.length === 0) return { text, notes };
  out.push(...lines.slice(close));
  return { text: out.join('\n'), notes };
}
