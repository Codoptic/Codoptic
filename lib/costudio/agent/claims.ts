/**
 * Claims about a real business that a film must not make unless the person gave them: "proven", "award-winning", "since 1950",
 * "a hot stone oven". Figures and dates are caught by the invented-facts check; these are the words that sell without a number.
 * A story may say what it likes, so checks.ts applies this to adverts, product films and events only. Pure.
 */

const CLAIMS: Array<[string, RegExp]> = [
  ['proven', /\bproven\b/i],
  ['award-winning', /\baward[- ]?winning\b|\bwinner of\b|\bwon (an? )?awards?\b/i],
  ['number one', /\bnumber one\b|\bno\.? ?1\b|#1\b/i],
  ['the best', /\bthe best\b|\bbest in\b|\bbest ever\b/i],
  ['since a year', /\b(since|established in|founded in)\s+\d{4}\b/i],
  ['family-owned', /\bfamily[- ]owned\b/i],
  ['hand-made', /\bhand-?made\b|\bhand-?crafted\b/i],
  ['hot stone oven', /\bhot stone oven\b|\bstone oven\b|\bstone[- ]baked\b/i],
  ['wood-fired', /\bwood[- ]fired\b/i],
  ['from scratch', /\bfrom scratch\b/i],
  ['organic', /\borganic\b/i],
  ['locally sourced', /\blocally[- ]sourced\b/i],
  ['guaranteed', /\bguarantee[ds]?\b/i],
  ['certified', /\bcertified\b/i],
  ['premium', /\bpremium\b/i],
  ['trusted by', /\btrusted by\b/i],
  ['world-class', /\bworld[- ]class\b/i],
  ['famous', /\bfamous\b|\blegendary\b/i],
  ['cheapest', /\bcheapest\b|\blowest price\b/i],
  ['secret recipe', /\bsecret recipe\b|\boriginal recipe\b|\bfamily recipe\b/i],
];

/** The claims a text makes, by their names, in the order they appear in the list. */
export function claimsIn(text: string): string[] {
  return CLAIMS.filter(([, re]) => re.test(text)).map(([label]) => label);
}

/** True when the person's own words make the claim too. */
export function claimGiven(label: string, given: string): boolean {
  const pattern = CLAIMS.find(([l]) => l === label)?.[1];
  return pattern ? pattern.test(given) : false;
}
