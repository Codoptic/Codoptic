import { THEMES } from '../themes';

/**
 * The themes the measured fault checks draw. An ordinary run takes the five whose faces and weights differ most, because all
 * thirteen draw some four thousand boards. Run with CODESIGN_ALL_THEMES=1 after a change to a layout, a theme or a font.
 */
const MOST_DIFFERENT = ['paper-serif', 'high-contrast', 'night-ink', 'plain-corporate', 'paper-mono'];
export const FAULT_THEMES = process.env.CODESIGN_ALL_THEMES === '1' ? THEMES : THEMES.filter((theme) => MOST_DIFFERENT.includes(theme.id));
