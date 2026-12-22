/**
 * Close JSON that was cut off mid-stream (a tool call that hit the output limit), so what arrived can be read.
 *
 * The text is walked once, tracking strings, escapes and open objects and arrays. At the end an open string is closed
 * (dropping a half-written escape), a key with no value gets null, a dangling comma or colon is dropped, and every open
 * object and array is closed. `cutKey` is the key whose string value was open when the text stopped: for a cut-off
 * `create_files`, "content" means the file being written was cut, and anything before it arrived whole.
 */
export interface ClosedJson {
  value: unknown;
  /** The key of the string value that was cut, or null when the text did not stop inside a value string. */
  cutKey: string | null;
}

interface Frame {
  type: 'object' | 'array';
  /** In an object: what comes next. */
  expect: 'key' | 'colon' | 'value' | 'comma';
  lastKey: string | null;
}

export function closePartialJson(raw: string): ClosedJson | null {
  const stack: Frame[] = [];
  let inString = false;
  let stringIsKey = false;
  let stringStart = 0;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') {
        inString = false;
        const top = stack[stack.length - 1];
        if (top?.type === 'object') {
          if (stringIsKey) {
            top.lastKey = JSON.parse(raw.slice(stringStart, i + 1)) as string;
            top.expect = 'colon';
          } else top.expect = 'comma';
        }
      }
      continue;
    }
    const top = stack[stack.length - 1];
    if (ch === '"') {
      inString = true;
      stringStart = i;
      stringIsKey = top?.type === 'object' && top.expect === 'key';
    } else if (ch === '{' || ch === '[') {
      if (top?.type === 'object') top.expect = 'comma';
      stack.push({ type: ch === '{' ? 'object' : 'array', expect: ch === '{' ? 'key' : 'value', lastKey: null });
    } else if (ch === '}' || ch === ']') {
      stack.pop();
    } else if (ch === ':' && top?.type === 'object') {
      top.expect = 'value';
    } else if (ch === ',' && top?.type === 'object') {
      top.expect = 'key';
    } else if (top?.type === 'object' && top.expect === 'value' && !/\s/.test(ch)) {
      top.expect = 'comma';
    }
  }

  let text = raw;
  let cutKey: string | null = null;
  const top = stack[stack.length - 1];
  if (inString) {
    // A half-written escape (`\`, `\u00`) cannot be closed: drop it.
    text = text.replace(/\\(?:u[0-9a-fA-F]{0,3})?$/, '');
    if (!stringIsKey && top?.type === 'object') cutKey = top.lastKey;
    text += '"';
    if (stringIsKey) text += ':null';
  } else {
    text = text.replace(/[\s,]+$/, '');
    if (top?.type === 'object' && top.expect === 'colon') text += ':null';
    else if (top?.type === 'object' && top.expect === 'value') text = text.replace(/:\s*$/, '') + ':null';
    // A bare literal or number cut short (`tru`, `12.`) is left to the parse below.
  }
  for (let i = stack.length - 1; i >= 0; i -= 1) text += stack[i]!.type === 'object' ? '}' : ']';
  try {
    return { value: JSON.parse(text), cutKey };
  } catch {
    return null;
  }
}
