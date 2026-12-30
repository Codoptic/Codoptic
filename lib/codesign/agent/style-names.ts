/**
 * Tidies the styles a change asks for, before they reach the design. A camel-case name is written as its CSS name (fontSize
 * becomes font-size). A style that is not allowed, or whose value is not, is left out with a note, and the rest of the change
 * still goes in. Pure: the core keeps its own checks.
 */
import { CSS_NAME_RE, CSS_PROPS, cssValueProblem } from '../allow';

export interface TidyStyles {
  set: Record<string, string>;
  notes: string[];
}

export function tidyStyles(input: Record<string, unknown>): TidyStyles {
  const set: Record<string, string> = {};
  const notes: string[] = [];
  for (const [raw, value] of Object.entries(input)) {
    const prop = raw.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
    if (prop !== raw) notes.push(`${raw} is written as ${prop}.`);
    if (typeof value !== 'string' && typeof value !== 'number') {
      notes.push(`The style "${raw}" must be text, so it is left out.`);
      continue;
    }
    const text = String(value);
    if (!CSS_NAME_RE.test(prop) || !CSS_PROPS.has(prop)) {
      notes.push(`The style "${raw}" is not allowed, so it is left out.`);
      continue;
    }
    const problem = text === '' ? null : cssValueProblem(text, prop);
    if (problem) {
      notes.push(`The style "${raw}" is left out: ${problem}`);
      continue;
    }
    set[prop] = text;
  }
  return { set, notes };
}
