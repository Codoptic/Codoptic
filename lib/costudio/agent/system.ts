/** What the model is told each turn. Short and plain: the code has already chosen the shape, so the words here only say what to do. */
import type { Project } from '../types';
import type { Shape } from './shape';
import { isNarrated } from './narration';

/** The voice's default rate, words a minute. A slot's word limit is worked out from it. */
const WORDS_PER_MINUTE = 170;

const TONE = 'Reply to the person in two or three short, plain sentences. Use only the words the person gave for facts, names, figures, dates and quotes. If something you need must come from the person, ask for it once. Say pictures are being made only when make_stills says so.';

/** The planner is told when the film is told by a voice: every shot a line, no two silent in a row, and a repeat is sent back. */
const TOLD = 'This film is told by a storyteller. Give every shot one short line of narration, in its own words, that moves the story on. No two shots in a row may be without a line. A line that says what an earlier shot said is sent back with both lines quoted.';

/** `words` are the person's own words for the film; a narrator or storyteller in them makes the film told, as does a story. */
export function filmSystemPrompt(film: Project | null, shape: Shape | null, words = ''): string {
  if (!film) {
    const slots = shape
      ? shape.slots.map((s) => `${s.index} (${s.role}, ${s.seconds}s, at most ${Math.floor((s.seconds * WORDS_PER_MINUTE) / 60)} words): ${s.help}`).join('\n')
      : '';
    return [
      'You plan a short film from the person\'s sentence. Call plan_film once with the title, purpose, audience, look, references and one shot per slot.',
      'Name each shot in plain words, such as "Bread on the counter". Each picture says what it shows, with no words, signs or numbers. Each line is short narration and says something new.',
      'References: list each person, animal, product or place that appears in two or more shots, with one look in words. Each shot lists the ids of the references it shows.',
      shape && isNarrated(words, shape.kind) ? TOLD : '',
      slots ? `The slots, in order:\n${slots}` : '',
      TONE,
    ]
      .filter(Boolean)
      .join('\n\n');
  }
  return [
    'The film exists. Read it with read_film when unsure, then change it with change_film: a list of changes, each with an "op".',
    'To make pictures for shots that have none, call make_stills.',
    TONE,
  ].join('\n\n');
}
