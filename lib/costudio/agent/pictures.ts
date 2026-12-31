/**
 * Keeps words out of the picture. The picture maker draws badly from words, and titles are drawn by code, so a picture must
 * not ask for a sign, a label, a screen, a number or a letter. A sign or a quoted phrase is taken out when the picture still
 * works without it; a picture that is about its words is refused. Pure.
 */

/** Words that only ever make a picture show writing: taken out of the words when the rest of the picture still stands. */
const SIGN_WORDS = /\b(sign|signs|signage|signboard|logo|logos|label|labels)\b/gi;
/** Words that show writing, numbers or screens, where removing them would change what the picture is. */
const REFUSE: Array<[RegExp, string]> = [
  [/\bmenus?\b/i, 'menu'],
  [/\bletters?\b/i, 'letter'],
  [/\bnewspapers?\b/i, 'newspaper'],
  [/\bbooks?\b.*\b(cover|title|page)s?\b/i, 'book cover'],
  [/\bposters?\b|\bbillboards?\b/i, 'poster'],
  [/\bscreens?\b|\bmonitors?\b|\bphones? showing\b/i, 'screen'],
  [/\bnumbers?\b|\bdigits?\b|\bprice tags?\b|\breceipts?\b/i, 'number'],
  [/\b(text|words?|writing|written|lettering|headlines?|captions?|subtitles?)\b/i, 'words'],
  [/\d{2,}|\d\s?(am|pm)\b|\d:\d\d/i, 'number'],
];

export interface PictureWords {
  text: string;
  /** Why the picture was refused: the word that asks for writing, numbers or a screen. Null when it is fine. */
  refused: string | null;
  /** True when code took words out of the picture. */
  changed: boolean;
}

export function pictureWords(picture: string): PictureWords {
  let text = picture.trim();
  // Quoted words go with the words that introduce them: says "...", reads "...", reading '...'.
  text = text.replace(/\b(?:that|which)?\s*(?:says|reads|reading|saying|saying:|written|labelled|labeled)\s*(?:["“][^"”]*["”]|['‘](?:[^'’]|['’](?=\p{L}))*['’])/giu, '');
  // A single quote opens only where no letter stands before it, and one inside a word is an apostrophe: "the driver's cap" is not a quote.
  text = text.replace(/["“][^"”]*["”]|(?<![\p{L}\p{N}])['‘](?:[^'’]|['’](?=\p{L}))*['’](?!\p{L})/gu, '');
  text = text.replace(SIGN_WORDS, '');
  text = text.replace(/\s{2,}/g, ' ').replace(/\s+([,.])/g, '$1').replace(/\b(with|above|below|on|that|which)\s*(a|an|the)?\s*(?=[.,]|$)/gi, '').replace(/\s+/g, ' ').trim();
  text = text.replace(/\b(a|an|the)\s+(?=[.,]|$)/gi, '').trim();
  const refused = REFUSE.find(([re]) => re.test(text))?.[1] ?? null;
  return { text, refused, changed: text !== picture.trim() };
}
