/**
 * A complaint that a name is missing from what a module gives, where nobody said that the module gives it.
 *
 * Long run, 3 January 2027: a specification describes a constant inside a file. The check complained that the file does not export it, so
 * the agent replaced a right `module.exports = app` with an object that holds the constant, and 68 of 199 hidden tests failed on that line.
 */
const SAYS_MISSING = /\b(?:not|never|nor|n't|without|no|missing|lacks?)\b[^.]{0,40}\bexport|\bexport(?:s|ed)?\b[^.]{0,30}\b(?:missing|undefined)/i;

/** Names the probe reads from a file of the project: `index.LIMIT`, and `const { LIMIT } = index` or `= require('../index.js')`. */
function readFromModules(probe: string): Set<string> {
  const names = new Set<string>();
  const modules = new Set<string>();
  const list = (words: string) => words.split(',').map((word) => word.trim().split(/\s*(?::|=|\sas\s)\s*/)[0]!.trim()).filter((word) => /^[A-Za-z_$][\w$]*$/.test(word));
  for (const match of probe.matchAll(/import\s+(?:\*\s+as\s+)?([A-Za-z_$][\w$]*)?\s*,?\s*(?:\{([^}]*)\})?\s*from\s*['"]\.{1,2}\/[^'"]+['"]/g)) {
    if (match[1]) modules.add(match[1]);
    for (const name of list(match[2] ?? '')) names.add(name);
  }
  for (const match of probe.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+import|require)\(\s*['"]\.{1,2}\//g)) modules.add(match[1]!);
  for (const match of probe.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:(?:await\s+import|require)\(\s*['"]\.{1,2}\/|([A-Za-z_$][\w$]*)\b)/g)) {
    if (!match[2] || modules.has(match[2])) for (const name of list(match[1]!)) names.add(name);
  }
  // Not in a path: `'../index.js'` would read as `index.js`, a name that any request with that file in it asks for.
  const code = probe.replace(/(['"])(?:\\.|(?!\1)[^\\\n])*\1/g, "''");
  for (const match of code.matchAll(/\b([A-Za-z_$][\w$]*)(?:\.default)?\??\.([A-Za-z_$][\w$]*)/g)) if (modules.has(match[1]!) && match[2] !== 'default') names.add(match[2]!);
  names.delete('show');
  return names;
}

const has = (text: string, name: string) => new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(text);

/**
 * The names the complaint calls missing although neither the request names them nor a line of its documents says they are exported.
 * Empty when one of them was asked for: that part of the complaint stands on its own.
 */
export function notOffered(input: { request: string; documents: string; probe: string; why: string }): string[] {
  if (!SAYS_MISSING.test(input.why)) return [];
  const missing = [...readFromModules(input.probe)].filter((name) => has(input.why, name));
  const asked = (name: string) => has(input.request, name) || input.documents.split('\n').some((line) => /\bexport/i.test(line) && has(line, name));
  return missing.some(asked) ? [] : missing;
}
