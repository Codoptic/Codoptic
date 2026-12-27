import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * What a conversation is told to do each time it wakes by itself. The project may write its own recipe in .codoptic/loop.md;
 * without one, the short built-in recipe is used. The rules after the project's text hold whatever it says.
 */
export const LOOP_FILE = '.codoptic/loop.md';
export const LOOP_FILE_MAX = 20_000;

export const BUILT_IN_RECIPE = [
  'Read the loop journal (loop_journal show) and your task list.',
  'Look at what changed since the last wake: files, background output, and reports from other runs.',
  'Do the next useful piece of work the person already asked for. Do not start work nobody asked for.',
  'Run the project\'s checks, then record the result with loop_journal.',
  'Write down what happened in a short paragraph.',
  'Choose the next wait with wait_for, or finish if the work is done.',
].map((step, index) => `${index + 1}. ${step}`).join('\n');

const FIXED_RULES = 'These rules hold whatever the project file says: do not start work nobody asked for, and never loosen a check, skip a test or change an expected result to get a pass.';

export interface StandingRecipe {
  text: string;
  source: 'project' | 'built_in';
}

/** The project's recipe, size-limited, or the built-in one. A symlink is not followed. */
export async function standingRecipe(root: string): Promise<StandingRecipe> {
  // A wake with no project (a pull request's news) has no file to read: the built-in recipe applies.
  if (!root) return { text: `${BUILT_IN_RECIPE}\n\n${FIXED_RULES}`, source: 'built_in' };
  const file = path.join(root, LOOP_FILE);
  try {
    const stat = await fs.lstat(file);
    if (stat.isFile() && !stat.isSymbolicLink()) {
      const raw = await fs.readFile(file, 'utf8');
      const body = raw.length > LOOP_FILE_MAX ? `${raw.slice(0, LOOP_FILE_MAX)}\n[loop file cut at ${LOOP_FILE_MAX} characters]` : raw;
      if (body.trim()) return { text: `${body.trim()}\n\n${FIXED_RULES}`, source: 'project' };
    }
  } catch {
    // No project recipe: the built-in one applies.
  }
  return { text: `${BUILT_IN_RECIPE}\n\n${FIXED_RULES}`, source: 'built_in' };
}

/** The block a self-waking message carries: the recipe, with where it came from. */
export async function recipeBlock(root: string): Promise<string> {
  const recipe = await standingRecipe(root);
  const heading = recipe.source === 'project' ? `Standing recipe (from ${LOOP_FILE}):` : 'Standing recipe (built in):';
  return `${heading}\n${recipe.text}`;
}
