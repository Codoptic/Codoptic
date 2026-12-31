/**
 * The count a finish line asks for: "120 ledgers", or "one hundred and twenty ledgers". Pure, so the goal's name and its progress
 * line can use it without touching the disk.
 */
const UNITS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const COUNTED = /^(ledgers?|invoices?|files?|rows?|lines?|items?|ideas?|entries|names?|points?|steps?|tips?|options?|herbs?|pages?|sections?|notes?|reports?|documents?)$/u;

/** The count and the thing counted in a finish line: "120 ledgers", or "one hundred and twenty ledgers". Null when none. */
export function countOf(condition: string): { total: number; noun: string } | null {
  const words = condition.toLowerCase().replace(/[,;:]/gu, ' ').split(/\s+/u).filter(Boolean);
  for (let index = 0; index < words.length; index += 1) {
    const noun = words[index]!.replace(/[.?!]+$/u, '');
    if (!COUNTED.test(noun)) continue;
    // The number is the run of number words (or digits) just before the noun, with "and" allowed between them.
    let start = index;
    while (start > 0 && index - start < 7) {
      const word = words[start - 1]!;
      const numeric = /^\d+$/u.test(word) || word in UNITS || word === 'hundred' || word === 'thousand' || (word === 'and' && start < index && start - 1 >= 0);
      if (!numeric) break;
      start -= 1;
    }
    const phrase = words.slice(start, index).filter((word) => word !== 'and');
    if (!phrase.length) continue;
    let total = 0;
    let current = 0;
    let ok = true;
    for (const word of phrase) {
      if (/^\d+$/u.test(word)) current += Number(word);
      else if (word === 'hundred') current = (current || 1) * 100;
      else if (word === 'thousand') { total += (current || 1) * 1000; current = 0; }
      else if (word in UNITS) current += UNITS[word]!;
      else ok = false;
    }
    if (ok && total + current > 0) return { total: total + current, noun };
  }
  return null;
}
