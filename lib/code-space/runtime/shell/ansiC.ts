/**
 * Bash and zsh read `$'...'` as ANSI-C quoting (`$'\x63p'` is `cp`) and `$"..."` as a translated string. The parser reads the
 * first as a variable followed by a quote, so `$'cp' a ~/b` looked like an unknown program (QA3-01). This turns each into the
 * plain quoting a POSIX reader understands, with the same text, before the line is analysed.
 */
function decodeEscapes(body: string): string {
  let out = '';
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!;
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = body[i + 1];
    if (next === undefined) {
      out += '\\';
      break;
    }
    i += 1;
    const simple: Record<string, string> = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };
    if (next in simple) {
      out += simple[next]!;
    } else if (next === 'x') {
      const hex = /^[0-9a-fA-F]{1,2}/.exec(body.slice(i + 1))?.[0];
      if (hex) { out += String.fromCharCode(parseInt(hex, 16)); i += hex.length; } else out += '\\x';
    } else if (next === 'u' || next === 'U') {
      const hex = new RegExp(`^[0-9a-fA-F]{1,${next === 'u' ? 4 : 8}}`).exec(body.slice(i + 1))?.[0];
      if (hex) { out += String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)); i += hex.length; } else out += `\\${next}`;
    } else if (/[0-7]/.test(next)) {
      const oct = /^[0-7]{1,3}/.exec(body.slice(i))?.[0] ?? next;
      out += String.fromCharCode(parseInt(oct, 8) & 0xff);
      i += oct.length - 1;
    } else if (next === 'c' && body[i + 1] !== undefined) {
      out += String.fromCharCode(body.charCodeAt(i + 1) & 0x1f);
      i += 1;
    } else {
      out += `\\${next}`;
    }
  }
  return out;
}

/** True when the line has `$'` or `$"` outside any other quoting, so the decode below changed something. */
export function hasAnsiCQuoting(line: string): boolean {
  return decodeAnsiCQuotes(line) !== line;
}

export function decodeAnsiCQuotes(line: string): string {
  let out = '';
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (quote === "'") {
      out += ch;
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '\\') {
      out += ch + (line[i + 1] ?? '');
      i += 1;
      continue;
    }
    if (quote === '"') {
      out += ch;
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === '$' && line[i + 1] === "'") {
      // Read to the closing quote, where a backslash protects the next character.
      let j = i + 2;
      while (j < line.length && line[j] !== "'") j += line[j] === '\\' ? 2 : 1;
      if (j >= line.length) {
        out += line.slice(i);
        break;
      }
      out += `'${decodeEscapes(line.slice(i + 2, j)).replace(/'/g, "'\\''")}'`;
      i = j;
      continue;
    }
    if (ch === '$' && line[i + 1] === '"') {
      // A translated string reads as an ordinary double-quoted one here: drop the dollar sign and keep the quote.
      out += '"';
      quote = '"';
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    out += ch;
  }
  return out;
}
