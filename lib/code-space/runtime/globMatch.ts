/**
 * Glob matching in time that grows with the length of the path times the length of the pattern. The earlier version built
 * one regular expression with a `[^/]*` for each star, and a pattern such as `*a*a*a*a*b` held the server's only thread
 * for minutes on a 40-character name (QA, 2026-12-23).
 *
 * Supports `**`, `*`, `?`, `{a,b}` and character classes, against the whole text.
 */
type Token = { kind: 'char'; char: string } | { kind: 'one' } | { kind: 'star' } | { kind: 'globstar' } | { kind: 'folders' } | { kind: 'class'; test: RegExp };

const MAX_ALTERNATIVES = 256;

/** `{a,b}` written out as one pattern per choice. An unclosed brace is an ordinary character. */
function alternatives(pattern: string): string[] {
  let done = [''];
  let index = 0;
  while (index < pattern.length) {
    const char = pattern[index]!;
    const close = char === '{' ? pattern.indexOf('}', index) : -1;
    if (close === -1) {
      done = done.map((text) => text + char);
      index += 1;
      continue;
    }
    const options = pattern.slice(index + 1, close).split(',');
    if (done.length * options.length > MAX_ALTERNATIVES) throw new Error('The pattern has too many {a,b} choices.');
    done = done.flatMap((text) => options.map((option) => text + option));
    index = close + 1;
  }
  return done;
}

function tokens(pattern: string): Token[] {
  const list: Token[] = [];
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === '*' && pattern[index + 1] === '*') {
      const folders = pattern[index + 2] === '/';
      list.push({ kind: folders ? 'folders' : 'globstar' });
      index += folders ? 2 : 1;
    } else if (char === '*') list.push({ kind: 'star' });
    else if (char === '?') list.push({ kind: 'one' });
    else if (char === '[' && pattern.indexOf(']', index + 1) !== -1) {
      const close = pattern.indexOf(']', index + 1);
      list.push({ kind: 'class', test: new RegExp(`^${pattern.slice(index, close + 1).replace(/^\[!/, '[^')}$`) });
      index = close;
    } else list.push({ kind: 'char', char });
  }
  return list;
}

/** Follows every way the pattern could match at once, so no way is tried twice. */
function matchesTokens(text: string, list: Token[]): boolean {
  let states = new Set<number>();
  // `folders` is `(?:.*\/)?`: nothing, or anything that ends in a slash.
  const enter = (into: Set<number>, state: number) => {
    let at = state;
    for (;;) {
      if (into.has(at)) return;
      into.add(at);
      const kind = list[at]?.kind;
      if (kind !== 'star' && kind !== 'globstar' && kind !== 'folders') return;
      at += 1;
    }
  };
  enter(states, 0);
  for (const char of text) {
    const next = new Set<number>();
    for (const state of states) {
      const token = list[state];
      if (!token) continue;
      if (token.kind === 'char' ? token.char === char : token.kind === 'one' ? char !== '/' : token.kind === 'class' ? token.test.test(char) : false) enter(next, state + 1);
      else if (token.kind === 'globstar' || (token.kind === 'star' && char !== '/')) enter(next, state);
      else if (token.kind === 'folders') {
        // Stay inside the run of folders; it may end only on a slash, which is not the same as matching nothing here.
        next.add(state);
        if (char === '/') enter(next, state + 1);
      }
    }
    if (!next.size) return false;
    states = next;
  }
  return states.has(list.length);
}

export function globMatches(text: string, pattern: string, options: { ignoreCase?: boolean } = {}): boolean {
  const fold = (value: string) => (options.ignoreCase ? value.toLowerCase() : value);
  return alternatives(fold(pattern)).some((choice) => matchesTokens(fold(text), tokens(choice)));
}
