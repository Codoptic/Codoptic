/**
 * Words that stop Tic when a chat channel sends them while Tic is working. Only a message that is exactly one of these
 * counts: "Don't stop", "stop by the shop" and "cancel my 3pm" are ordinary messages, and become a change of direction.
 */
const STOP_WORDS = new Set([
  'stop',
  'stop it',
  'stop that',
  'please stop',
  'stop please',
  'cancel',
  'cancel it',
  'cancel that',
  'please cancel',
  'never mind',
  'nevermind',
]);

export function isStopWords(text: string): boolean {
  const words = text.trim().toLowerCase().replace(/[.!?…]+$/u, '').replace(/\s+/g, ' ').trim();
  return STOP_WORDS.has(words);
}
