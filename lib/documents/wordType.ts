/**
 * The type scale of a Word file. Title 24 pt, section headings 15, subsections 12, body 10.5 and captions 10. These
 * sizes are for Word only: decks and flyers keep the theme's own scale.
 */
import type { Theme } from './themes';

export function wordTheme(base: Theme): Theme {
  return { ...base, scale: { display: 24, title: 24, heading: 15, sub: 12, body: 10.5, caption: 10, min: 10 } };
}
