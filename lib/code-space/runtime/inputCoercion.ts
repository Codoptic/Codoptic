/**
 * Repair tool arguments that arrive as strings where the schema asks for an array, object, number
 * or boolean. Several models (gpt-oss, some Llama and Qwen builds) JSON-encode nested arguments, so
 * `edits` arrives as the text "[{...}]" and the tool rejects a perfectly good edit. Parsing it
 * costs nothing and turns a wasted turn into a working call. Only a value that parses to the
 * expected type is replaced; anything else is passed through for the tool's own validation.
 */
type Schema = { properties?: Record<string, { type?: string | string[] }> } | undefined;

function wanted(type: string | string[] | undefined): string[] {
  return Array.isArray(type) ? type : type ? [type] : [];
}

export function coerceToolInput(input: Record<string, unknown> | undefined, schema: Schema): Record<string, unknown> {
  if (!input || typeof input !== 'object' || !schema?.properties) return input ?? {};
  let changed = false;
  const next: Record<string, unknown> = { ...input };
  for (const [key, value] of Object.entries(input)) {
    if (typeof value !== 'string') continue;
    const types = wanted(schema.properties[key]?.type);
    if (!types.length || types.includes('string')) continue;
    const text = value.trim();
    if (types.includes('array') || types.includes('object')) {
      if (!/^[[{]/.test(text)) continue;
      try {
        const parsed: unknown = JSON.parse(text);
        const isArray = Array.isArray(parsed);
        if ((isArray && types.includes('array')) || (!isArray && parsed && typeof parsed === 'object' && types.includes('object'))) {
          next[key] = parsed;
          changed = true;
        }
      } catch {
        // not valid JSON: leave it for the tool to report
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
