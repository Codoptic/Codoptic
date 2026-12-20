import { createRequire } from 'node:module';
import path from 'node:path';
import { LANGUAGES, languageForPath, type LanguageSpec } from './languages';

/**
 * Definitions and references in one source file, read with tree-sitter (WASM, so no native build and the same on
 * every platform). This is syntax only: a reference is a name, matched to definitions by name, so it is a ranking
 * signal. For an exact answer about one symbol the `lsp` tool asks the language server.
 */
export interface Definition {
  name: string;
  kind: string;
  /** 1-based line of the name. */
  line: number;
  /** The source line, trimmed, for display. */
  signature: string;
}

export interface FileTags {
  defs: Definition[];
  /** Names used in this file and how often, capped to the most used. */
  refs: Record<string, number>;
}

/** Larger files are skipped: they are generated or data, and parsing them costs more than the map gains. */
export const MAX_PARSE_BYTES = 1024 * 1024;
const MAX_REFS_PER_FILE = 300;
const MINIFIED_MIN_CHARS = 100_000;
const MINIFIED_AVG_LINE_CHARS = 500;
/** A use as `object.name(...)` counts for this much of a direct use. */
const MEMBER_REF_WEIGHT = 0.3;
const MAX_DEFS_PER_FILE = 400;

interface TsNode {
  text: string;
  startPosition: { row: number };
}
interface TsCapture {
  name: string;
  node: TsNode;
}
interface TsQuery {
  captures(node: unknown): TsCapture[];
}
interface TsParser {
  setLanguage(language: unknown): unknown;
  parse(text: string): { rootNode: unknown; delete?: () => void } | null;
  delete?: () => void;
}
interface TsModule {
  Parser: { new (): TsParser; init(options: { locateFile: (file: string) => string }): Promise<void> };
  Language: { load(input: string): Promise<unknown> };
  Query: new (language: unknown, source: string) => TsQuery;
}

interface Loaded {
  language: unknown;
  queries: TsQuery[];
}

let runtime: Promise<{ mod: TsModule; dir: string } | null> | null = null;
const loaded = new Map<string, Promise<Loaded | null>>();
let parser: TsParser | null = null;

function wasmDirectory(): string | null {
  const candidates = [path.join(process.cwd(), 'package.json'), path.join(__dirname ?? process.cwd(), 'package.json')];
  for (const base of candidates) {
    try {
      return path.dirname(createRequire(base).resolve('@vscode/tree-sitter-wasm/package.json')) + `${path.sep}wasm`;
    } catch {
      // Try the next place.
    }
  }
  return null;
}

async function loadRuntime(): Promise<{ mod: TsModule; dir: string } | null> {
  const dir = wasmDirectory();
  if (!dir) return null;
  try {
    // Loaded by absolute path so the bundler leaves the package and its .wasm files alone.
    const mod = createRequire(path.join(dir, 'x.js'))(path.join(dir, 'tree-sitter.js')) as TsModule;
    await mod.Parser.init({ locateFile: (file: string) => path.join(dir, file) });
    return { mod, dir };
  } catch {
    return null;
  }
}

async function loadLanguage(spec: LanguageSpec): Promise<Loaded | null> {
  runtime ??= loadRuntime();
  const ready = await runtime;
  if (!ready) return null;
  try {
    const language = await ready.mod.Language.load(path.join(ready.dir, spec.wasm));
    const queries: TsQuery[] = [];
    for (const pattern of spec.patterns) {
      try {
        queries.push(new ready.mod.Query(language, pattern));
      } catch {
        // A pattern this grammar version does not understand costs only itself.
      }
    }
    return queries.length ? { language, queries } : null;
  } catch {
    return null;
  }
}

/** True when the WASM runtime and at least one grammar can be loaded in this install. */
export async function symbolParsingAvailable(): Promise<boolean> {
  const spec = LANGUAGES[0]!;
  if (!loaded.has(spec.id)) loaded.set(spec.id, loadLanguage(spec));
  return (await loaded.get(spec.id)) !== null;
}

/** Tags for a file's text, or null when the language is not supported or the text is too large or cannot be parsed. */
export async function extractTags(relativePath: string, text: string): Promise<FileTags | null> {
  const spec = languageForPath(relativePath);
  if (!spec || text.length > MAX_PARSE_BYTES) return null;
  // A large file of very long lines is minified or generated output: parsing it holds the event loop for over a second and adds
  // nothing to the map (QA pass 1 L1).
  if (text.length > MINIFIED_MIN_CHARS && text.length / (text.split('\n').length || 1) > MINIFIED_AVG_LINE_CHARS) return null;
  if (!loaded.has(spec.id)) loaded.set(spec.id, loadLanguage(spec));
  const ready = await loaded.get(spec.id);
  const host = runtime ? await runtime : null;
  if (!ready || !host) return null;
  parser ??= new host.mod.Parser();
  const lines = text.split('\n');
  let tree: ReturnType<typeof parser.parse> | null = null;
  try {
    parser.setLanguage(ready.language);
    tree = parser.parse(text);
    if (!tree) return null;
    const defs: Definition[] = [];
    const refs = new Map<string, number>();
    const seen = new Set<string>();
    for (const query of ready.queries) {
      for (const capture of query.captures(tree.rootNode)) {
        const name = capture.node.text;
        if (!name || name.length > 120) continue;
        const row = capture.node.startPosition.row;
        if (capture.name === 'ref' || capture.name === 'ref.member') {
          refs.set(name, (refs.get(name) ?? 0) + (capture.name === 'ref' ? 1 : MEMBER_REF_WEIGHT));
        } else if (capture.name.startsWith('def.')) {
          // One definition per name and line: an exported arrow function matches both the function and const patterns.
          const key = `${name}:${row}`;
          if (seen.has(key) || defs.length >= MAX_DEFS_PER_FILE) continue;
          seen.add(key);
          defs.push({ name, kind: capture.name.slice(4), line: row + 1, signature: (lines[row] ?? '').replace(/\s+/g, ' ').trim().slice(0, 110) });
        }
      }
    }
    defs.sort((a, b) => a.line - b.line);
    const top = [...refs.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_REFS_PER_FILE);
    return { defs, refs: Object.fromEntries(top.map(([name, count]) => [name, Math.round(count * 100) / 100])) };
  } catch {
    return null;
  } finally {
    // The parse tree lives in WebAssembly memory, so it is freed on every path, including a failed query (QA L8).
    tree?.delete?.();
  }
}
