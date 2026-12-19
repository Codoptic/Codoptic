/**
 * A JSON reader that refuses what JSON.parse accepts silently: a repeated key (the last one wins there, which is how a
 * second "docs" entry would replace the first one the user reviewed, MCP audit F19), a reserved key, and nesting past a
 * fixed depth.
 */
export class DuplicateKeyError extends Error {
  readonly key: string;

  constructor(key: string) {
    super(`duplicate key "${key}"`);
    this.name = 'DuplicateKeyError';
    this.key = key;
  }
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

export function parseJsonStrict(text: string, maxDepth = 32): unknown {
  let index = 0;

  const skipSpace = () => {
    while (index < text.length && ' \t\r\n'.includes(text[index] ?? '')) index += 1;
  };

  const readString = (): string => {
    const start = index;
    index += 1;
    while (index < text.length) {
      const char = text[index];
      if (char === '\\') index += 2;
      else if (char === '"') {
        index += 1;
        return JSON.parse(text.slice(start, index)) as string;
      } else index += 1;
    }
    throw new SyntaxError('unterminated string');
  };

  const readValue = (depth: number): unknown => {
    if (depth > maxDepth) throw new SyntaxError('nesting is too deep');
    skipSpace();
    const char = text[index];
    if (char === '{') {
      index += 1;
      const object: Record<string, unknown> = {};
      const seen = new Set<string>();
      skipSpace();
      if (text[index] === '}') {
        index += 1;
        return object;
      }
      for (;;) {
        skipSpace();
        if (text[index] !== '"') throw new SyntaxError('expected a key');
        const key = readString();
        if (seen.has(key)) throw new DuplicateKeyError(key);
        if (key === '__proto__') throw new SyntaxError('reserved key');
        seen.add(key);
        skipSpace();
        if (text[index] !== ':') throw new SyntaxError('expected ":"');
        index += 1;
        object[key] = readValue(depth + 1);
        skipSpace();
        if (text[index] === ',') {
          index += 1;
          continue;
        }
        if (text[index] === '}') {
          index += 1;
          return object;
        }
        throw new SyntaxError('expected "," or "}"');
      }
    }
    if (char === '[') {
      index += 1;
      const list: unknown[] = [];
      skipSpace();
      if (text[index] === ']') {
        index += 1;
        return list;
      }
      for (;;) {
        list.push(readValue(depth + 1));
        skipSpace();
        if (text[index] === ',') {
          index += 1;
          continue;
        }
        if (text[index] === ']') {
          index += 1;
          return list;
        }
        throw new SyntaxError('expected "," or "]"');
      }
    }
    if (char === '"') return readString();
    if (text.startsWith('true', index)) {
      index += 4;
      return true;
    }
    if (text.startsWith('false', index)) {
      index += 5;
      return false;
    }
    if (text.startsWith('null', index)) {
      index += 4;
      return null;
    }
    NUMBER.lastIndex = index;
    const match = NUMBER.exec(text);
    if (match) {
      index += match[0].length;
      return Number(match[0]);
    }
    throw new SyntaxError('unexpected token');
  };

  const value = readValue(0);
  skipSpace();
  if (index !== text.length) throw new SyntaxError('trailing data');
  return value;
}
