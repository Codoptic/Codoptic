/**
 * Lenient JSON extraction for model replies (fences, leading prose). A dependency-free leaf so both the
 * provider layer (tool shim) and the planning layer can use it without importing each other.
 */

function firstJsonSlice(raw: string): string {
  const start = raw.search(/[\[{]/);
  if (start < 0) return raw.trim();

  const stack: string[] = [];
  let inString = false;
  let escaped = false;

  for (let i = start; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{' || ch === '[') {
      stack.push(ch === '{' ? '}' : ']');
      continue;
    }
    if (ch === '}' || ch === ']') {
      if (stack.pop() !== ch) break;
      if (stack.length === 0) return raw.slice(start, i + 1);
    }
  }

  return raw.slice(start).trim();
}

export function parseStructuredJson(raw: string): unknown {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    return JSON.parse(firstJsonSlice(cleaned));
  }
}
