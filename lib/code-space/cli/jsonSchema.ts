/** JSON Schema check for `codoptic exec --json-schema`. Covers the keywords a headless result usually needs. */

export function parseResultJson(text: string): unknown {
  const trimmed = text.trim();
  const direct = tryParse(trimmed);
  if (direct !== undefined) return direct;
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
  if (fence) {
    const inner = tryParse(fence[1]!.trim());
    if (inner !== undefined) return inner;
  }
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) return tryParse(trimmed.slice(start, end + 1));
  const listStart = trimmed.indexOf('[');
  const listEnd = trimmed.lastIndexOf(']');
  if (listStart >= 0 && listEnd > listStart) return tryParse(trimmed.slice(listStart, listEnd + 1));
  return undefined;
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export function jsonSchemaProblem(value: unknown, schema: unknown, at = ''): string | null {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return null;
  const spec = schema as Record<string, unknown>;
  const where = at || 'the result';
  if (Array.isArray(spec.enum) && !spec.enum.some((item) => same(item, value))) return `${where} is not one of the allowed values.`;
  if ('const' in spec && !same(spec.const, value)) return `${where} is not the required value.`;
  if (typeof spec.type === 'string' && !hasType(value, spec.type)) return `${where} must be ${spec.type}.`;
  if (Array.isArray(spec.type) && !spec.type.some((item) => typeof item === 'string' && hasType(value, item))) {
    return `${where} must be ${spec.type.join(' or ')}.`;
  }
  if (spec.type === 'object' || (value && typeof value === 'object' && !Array.isArray(value) && (spec.properties || spec.required))) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return `${where} must be object.`;
    const record = value as Record<string, unknown>;
    for (const key of Array.isArray(spec.required) ? spec.required : []) {
      if (typeof key === 'string' && !(key in record)) return `${where} is missing ${key}.`;
    }
    const properties = spec.properties && typeof spec.properties === 'object' && !Array.isArray(spec.properties)
      ? spec.properties as Record<string, unknown>
      : {};
    for (const [key, child] of Object.entries(properties)) {
      if (key in record) {
        const problem = jsonSchemaProblem(record[key], child, at ? `${at}.${key}` : key);
        if (problem) return problem;
      }
    }
    if (spec.additionalProperties === false) {
      const extra = Object.keys(record).find((key) => !(key in properties));
      if (extra) return `${where} has extra field ${extra}.`;
    }
  }
  if ((spec.type === 'array' || Array.isArray(value)) && spec.items) {
    if (!Array.isArray(value)) return `${where} must be array.`;
    for (let i = 0; i < value.length; i += 1) {
      const problem = jsonSchemaProblem(value[i], spec.items, `${at || 'the result'}[${i}]`);
      if (problem) return problem;
    }
  }
  return null;
}

function hasType(value: unknown, type: string): boolean {
  if (type === 'object') return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  if (type === 'array') return Array.isArray(value);
  if (type === 'string') return typeof value === 'string';
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'null') return value === null;
  return true;
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function jsonSchemaNote(schema: Record<string, unknown>): string {
  return `Your final answer must be JSON matching this schema, with no extra text:\n${JSON.stringify(schema)}`;
}
