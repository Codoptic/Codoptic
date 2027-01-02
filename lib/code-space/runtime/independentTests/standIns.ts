/**
 * What a probe made itself and handed to the code in place of something real: a client, a model, a store. Its author has read the
 * document and never the code, so the shape of a stand-in is a guess, and right code given a wrong one takes its path for a failure.
 * All six complaints of this kind that could be checked were false (the original code, which is right by definition, got the same or
 * refused the call), and a rebuild was changed to please three of them, so that it ran without the keys it has to ask for
 * (2 January 2027). Plain values and a callback the call itself takes (`retry(() => ...)`) are inputs, not stand-ins.
 */
const MADE_FUNCTION = /(?:^|[{,(]\s*)(?:async\s+)?([A-Za-z_$][\w$]*)\s*(?::\s*(?:async\s*)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>|:\s*(?:async\s+)?function\b|\([^()]*\)\s*\{)/gm;
const NOT_A_NAME = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'with', 'constructor']);
const NAMED_ONE = /(?<![\w$])(?:new\s+)?((?:fake|mock|stub|magicmock)\w*|\w+(?:Fake|Mock|Stub))\b(?=\s*(?:[=(:.{,)]|struct\b))/gi;
/** A function the file defines. It is a stand-in when it is then put into an object by its name: `{ client, callModel }`. */
const LOCAL_FUNCTION = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>|(?<![\w$.])function\s+([A-Za-z_$][\w$]*)/g;
/** A Python keyword argument or attribute given a function. */
const LAMBDA = /(?<![\w$])(\w+)\s*=\s*lambda\b/g;

/** A text the probe looks for in what came out. */
const LOOKS_FOR = /\.(?:includes|indexOf|startsWith|endsWith|search)\(\s*(['"`])((?:\\.|(?!\1)[^\\\n])+)\1/g;
const plain = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Wording a probe looks for that nobody asked for: two words or more, found neither in what was asked nor anywhere else in the probe. A
 * document that only tells what a text says was read as giving its words, and right code was called wrong for saying it its own way.
 */
export function ownWording(probe: string, asked: string): string[] {
  const known = plain(asked);
  return Array.from(probe.matchAll(LOOKS_FOR), (match) => match[2]!)
    .filter((words) => /\S\s+\S/.test(words) && !known.includes(plain(words)) && probe.split(words).length === 2);
}

export function standsIn(probe: string): string[] {
  const code = probe.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*(?:\/\/|#).*$/gm, '').replace(/(['"`])(?:\\.|(?!\1)[^\\\n])*\1/g, "''");
  const names = [MADE_FUNCTION, NAMED_ONE, LAMBDA].flatMap((pattern) => Array.from(code.matchAll(pattern), (match) => match[1]!));
  for (const match of code.matchAll(LOCAL_FUNCTION)) {
    const name = match[1] ?? match[2]!;
    const escaped = name.replace(/\$/g, '\\$');
    if (new RegExp(`[{,]\\s*(?:\\w+\\s*:\\s*)?${escaped}\\s*[,}]`).test(code)) names.push(name);
  }
  return [...new Set(names)].filter((name) => !NOT_A_NAME.has(name));
}
