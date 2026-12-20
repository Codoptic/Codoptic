/**
 * Which languages the symbol index reads, and what counts as a definition or a reference in each.
 *
 * A pattern is one tree-sitter query. They are compiled one at a time, so a grammar that does not know a node name
 * costs that one pattern, never the whole language. `@def.<kind>` captures the name of something defined here, and
 * `@ref` captures a name used here (a call, a type, an import), and `@ref.member` one used as `object.name(...)`, which
 * counts for less because `fs.readFile` says little about a function of the same name in your own code.
 */
export interface LanguageSpec {
  id: string;
  wasm: string;
  extensions: string[];
  patterns: string[];
}

const TS_PATTERNS = [
  '(class_declaration name: (type_identifier) @def.class)',
  '(abstract_class_declaration name: (type_identifier) @def.class)',
  '(interface_declaration name: (type_identifier) @def.interface)',
  '(type_alias_declaration name: (type_identifier) @def.type)',
  '(enum_declaration name: (identifier) @def.enum)',
  '(function_declaration name: (identifier) @def.function)',
  '(method_definition name: (property_identifier) @def.method)',
  '(variable_declarator name: (identifier) @def.function value: [(arrow_function) (function_expression)])',
  '(export_statement declaration: (lexical_declaration (variable_declarator name: (identifier) @def.const)))',
  '(call_expression function: (identifier) @ref)',
  '(call_expression function: (member_expression property: (property_identifier) @ref.member))',
  '(new_expression constructor: (identifier) @ref)',
  '(type_identifier) @ref',
  '(import_specifier name: (identifier) @ref)',
  '(extends_clause value: (identifier) @ref)',
  '(jsx_opening_element name: (identifier) @ref)',
  '(jsx_self_closing_element name: (identifier) @ref)',
];

const JS_PATTERNS = [
  '(class_declaration name: (identifier) @def.class)',
  '(function_declaration name: (identifier) @def.function)',
  '(method_definition name: (property_identifier) @def.method)',
  '(variable_declarator name: (identifier) @def.function value: [(arrow_function) (function_expression)])',
  '(export_statement declaration: (lexical_declaration (variable_declarator name: (identifier) @def.const)))',
  '(call_expression function: (identifier) @ref)',
  '(call_expression function: (member_expression property: (property_identifier) @ref.member))',
  '(new_expression constructor: (identifier) @ref)',
  '(import_specifier name: (identifier) @ref)',
  '(class_heritage (identifier) @ref)',
  '(jsx_opening_element name: (identifier) @ref)',
  '(jsx_self_closing_element name: (identifier) @ref)',
];

export const LANGUAGES: LanguageSpec[] = [
  { id: 'typescript', wasm: 'tree-sitter-typescript.wasm', extensions: ['.ts', '.mts', '.cts'], patterns: TS_PATTERNS },
  { id: 'tsx', wasm: 'tree-sitter-tsx.wasm', extensions: ['.tsx'], patterns: TS_PATTERNS },
  { id: 'javascript', wasm: 'tree-sitter-javascript.wasm', extensions: ['.js', '.mjs', '.cjs', '.jsx'], patterns: JS_PATTERNS },
  {
    id: 'python',
    wasm: 'tree-sitter-python.wasm',
    extensions: ['.py'],
    patterns: [
      '(class_definition name: (identifier) @def.class)',
      '(function_definition name: (identifier) @def.function)',
      '(call function: (identifier) @ref)',
      '(call function: (attribute attribute: (identifier) @ref.member))',
      '(import_from_statement name: (dotted_name (identifier) @ref))',
      '(import_from_statement name: (aliased_import name: (dotted_name (identifier) @ref)))',
      '(class_definition superclasses: (argument_list (identifier) @ref))',
      '(type (identifier) @ref)',
    ],
  },
  {
    id: 'go',
    wasm: 'tree-sitter-go.wasm',
    extensions: ['.go'],
    patterns: [
      '(function_declaration name: (identifier) @def.function)',
      '(method_declaration name: (field_identifier) @def.method)',
      '(type_spec name: (type_identifier) @def.type)',
      '(call_expression function: (identifier) @ref)',
      '(call_expression function: (selector_expression field: (field_identifier) @ref.member))',
      '(type_identifier) @ref',
    ],
  },
  {
    id: 'rust',
    wasm: 'tree-sitter-rust.wasm',
    extensions: ['.rs'],
    patterns: [
      '(function_item name: (identifier) @def.function)',
      '(struct_item name: (type_identifier) @def.struct)',
      '(enum_item name: (type_identifier) @def.enum)',
      '(trait_item name: (type_identifier) @def.trait)',
      '(type_item name: (type_identifier) @def.type)',
      '(call_expression function: (identifier) @ref)',
      '(call_expression function: (field_expression field: (field_identifier) @ref.member))',
      '(call_expression function: (scoped_identifier name: (identifier) @ref))',
      '(type_identifier) @ref',
    ],
  },
];

const BY_EXTENSION = new Map<string, LanguageSpec>();
for (const spec of LANGUAGES) for (const extension of spec.extensions) BY_EXTENSION.set(extension, spec);

export function languageForPath(filePath: string): LanguageSpec | null {
  const dot = filePath.lastIndexOf('.');
  if (dot < 0) return null;
  return BY_EXTENSION.get(filePath.slice(dot).toLowerCase()) ?? null;
}

/** Extensions of source code in languages the symbol index has no grammar for. Data, markup and config files are not counted. */
const UNINDEXED_SOURCE_EXTENSIONS = new Set([
  '.java', '.kt', '.kts', '.scala', '.swift', '.c', '.h', '.cc', '.cpp', '.hpp', '.cxx', '.hxx', '.hh', '.cs', '.php', '.rb', '.dart', '.lua',
  '.ex', '.exs', '.erl', '.hrl', '.hs', '.lhs', '.ml', '.mli', '.clj', '.cljs', '.cljc', '.r', '.jl', '.zig', '.nim', '.v', '.sv', '.groovy',
  '.pl', '.pm', '.ps1', '.psm1', '.m', '.mm', '.fs', '.fsx', '.cu', '.cuh', '.sh', '.bash', '.zsh', '.sql', '.vue', '.svelte', '.astro',
]);

/**
 * Source files the symbol index cannot read because its grammars cover six languages only, counted by extension. The repo map
 * says so, so "N of N source files indexed" is not read as "the whole project" (QA2 F5).
 */
export function unindexedSourceFiles(files: string[]): { count: number; byExtension: Array<[string, number]> } {
  const counts = new Map<string, number>();
  for (const file of files) {
    if (languageForPath(file)) continue;
    const dot = file.lastIndexOf('.');
    if (dot < 0 || file.lastIndexOf('/') > dot) continue;
    const extension = file.slice(dot).toLowerCase();
    if (UNINDEXED_SOURCE_EXTENSIONS.has(extension)) counts.set(extension, (counts.get(extension) ?? 0) + 1);
  }
  const byExtension = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return { count: byExtension.reduce((sum, [, n]) => sum + n, 0), byExtension };
}

/** One sentence for the repo-map header, or an empty string when every source file has a grammar. */
export function unindexedSourceNote(files: string[]): string {
  const { count, byExtension } = unindexedSourceFiles(files);
  if (!count) return '';
  const list = byExtension.slice(0, 4).map(([extension, n]) => `${extension} ${n}`).join(', ');
  return `${count} other source file${count === 1 ? '' : 's'} (${list}${byExtension.length > 4 ? ', …' : ''}) are in languages without a symbol index; search_text and glob still find them`;
}
