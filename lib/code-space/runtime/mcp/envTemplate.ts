/**
 * `${NAME}` and `${NAME:-default}`, as Claude Code writes them in mcp.json, and `${env:NAME}`, as Cursor writes it. Both read the
 * variable by its name. A variable that is unset or empty takes the default; with no default it fails and names the variable,
 * never its value.
 */
const TEMPLATE = /\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)(?::-([^{}]*))?\}/g;

export function hasTemplate(text: string): boolean {
  return new RegExp(TEMPLATE.source).test(text);
}

/** Why a `${` in the text is not a complete template, or null when every `${` is one. */
export function templateProblem(text: string): string | null {
  return text.replace(TEMPLATE, '').includes('${') ? 'has a "${" that is not a complete ${NAME} or ${NAME:-default}' : null;
}

/** Replaces every template with a fixed text, so a value can be checked for shape before its variables are known. */
export function fillTemplates(text: string, value: string): string {
  return text.replace(TEMPLATE, value);
}

export type ExpandResult = { ok: true; value: string } | { ok: false; variable: string };

export function expandTemplates(text: string, env: Record<string, string | undefined>): ExpandResult {
  const state: { missing: string } = { missing: '' };
  const value = text.replace(TEMPLATE, (_whole: string, name: string, fallback: string | undefined) => {
    const set = env[name];
    if (set !== undefined && set !== '') return set;
    if (fallback !== undefined) return fallback;
    if (!state.missing) state.missing = name;
    return '';
  });
  return state.missing ? { ok: false, variable: state.missing } : { ok: true, value };
}
