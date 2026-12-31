/** What the model is told each turn. Short and plain: the code has already chosen the shape, so the words here only say what to do. */
import type { Project } from '../types';
import type { Shape } from './shape';

/** The voice's default rate, words a minute. A slot's word limit is worked out from it. */
const WORDS_PER_MINUTE = 170;

const TONE = 'Reply to the person in two or three short, plain sentences. Use only the words the person gave for facts, names, figures, dates and quotes. If something you need must come from the person, ask for it once. Say pictures are being made only when make_stills says so.';

export function filmSystemPrompt(film: Project | null, shape: Shape | null): string {
  if (!film) {
    const slots = shape
      ? shape.slots.map((s) => `${s.index} (${s.role}, ${s.seconds}s, at most ${Math.floor((s.seconds * WORDS_PER_MINUTE) / 60)} words): ${s.help}`).join('\n')
      : '';
    return [
      'You plan a short film from the person\'s sentence. Call plan_film once with the title, purpose, audience, look, references and one shot per slot.',
      'Name each shot in plain words, such as "Bread on the counter". Each picture says what it shows, with no words, signs or numbers. Each line is short narration and says something new.',
      'References: list each person, animal, product or place that appears in two or more shots, with one look in words. Each shot lists the ids of the references it shows.',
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
