/**
 * Limits on a tool's input schema, checked at discovery (MCP audit F8). A schema that breaks them is never offered to
 * the model. References are refused outright: a $ref cycle is then impossible, and the check stays one pass.
 */
export const MAX_SCHEMA_BYTES = 128 * 1024;
export const MAX_SCHEMA_PROPERTIES = 200;
export const MAX_SCHEMA_DEPTH = 24;
export const MAX_DESCRIPTION_BYTES = 16 * 1024;
/** Tools one server may offer. A server with more is cut here and the rest are counted (QA pass 3 X-07). */
export const MAX_TOOLS_PER_SERVER = 200;

/** The reason a schema breaks a limit, or null when it is within them. */
export function schemaProblem(schema: unknown): string | null {
  let json: string;
  try {
    json = JSON.stringify(schema) ?? '';
  } catch {
    return 'the schema is not plain JSON';
  }
  if (Buffer.byteLength(json, 'utf8') > MAX_SCHEMA_BYTES) return `the schema is larger than ${MAX_SCHEMA_BYTES} bytes`;
  let properties = 0;
  const stack: Array<{ node: unknown; depth: number }> = [{ node: schema, depth: 0 }];
  while (stack.length) {
    const { node, depth } = stack.pop()!;
    if (depth > MAX_SCHEMA_DEPTH) return `the schema is nested deeper than ${MAX_SCHEMA_DEPTH}`;
    if (Array.isArray(node)) {
      for (const item of node) stack.push({ node: item, depth: depth + 1 });
      continue;
    }
    if (!node || typeof node !== 'object') continue;
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === '$ref') return 'references ($ref) are not supported in tool schemas';
      if (key === 'properties' && value && typeof value === 'object') properties += Object.keys(value).length;
      if (properties > MAX_SCHEMA_PROPERTIES) return `the schema has more than ${MAX_SCHEMA_PROPERTIES} properties`;
      stack.push({ node: value, depth: depth + 1 });
    }
  }
  return null;
}
