/** A request of this many words, or this long where a language puts no spaces between words, may hold the answer in words of its own. */
const MANY_WORDS = 12;
const LONG_TEXT = 90;
const SAYS_NOT_TO_ASK = /\b(?:do not|don['\u2019]?t|never|without|no need to|stop)\b[^.!?\n]{0,40}\b(?:ask\w*|question\w*|clarif\w*|check\w* with me|confirm\w*)\b|\bno (?:more )?questions?\b|\b(?:you (?:decide|choose|pick)|your (?:call|choice)|up to you)\b/i;

const wordsOf = (text: string): Set<string> => new Set(text.toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) ?? []);

/** The option labels of each question, however the model sent them: a list, or the same list as text. */
function optionsOf(input: unknown): string[][] {
  let questions = (input as { questions?: unknown } | null)?.questions;
  if (typeof questions === 'string') {
    try {
      questions = JSON.parse(questions);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(questions)) return [];
  return questions.map((question: { options?: unknown; choices?: unknown } | null) => {
    const options = question?.options ?? question?.choices;
    if (!Array.isArray(options)) return [];
    return options.map((option: unknown) => (typeof option === 'string' ? option : String((option as { label?: unknown } | null)?.label ?? '')));
  });
}

/**
 * Whether the person's message might already settle what the agent is about to ask, so the question is checked against it before they
 * are interrupted: it says not to ask, it names some of the options and not others, or it is long enough to answer in other words.
 * "Add caching." does none of these. Turned back there too, 7 of 10 questions were dropped and the agent built one guess (comparison
 * of 2 January 2027).
 */
export function couldSettle(request: string, input: unknown): boolean {
  const text = request.trim();
  if (text.length >= LONG_TEXT || text.split(/\s+/).length >= MANY_WORDS || SAYS_NOT_TO_ASK.test(text)) return true;
  const said = wordsOf(text);
  return optionsOf(input).some((labels) => {
    const options = labels.map(wordsOf);
    return [...said].some((word) => {
      const named = options.filter((option) => option.has(word)).length;
      return named > 0 && named < options.length;
    });
  });
}
