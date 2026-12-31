/**
 * The tidy tools Tic is given. Planning changes nothing. Applying a plan needs one yes for the whole plan, shown as a list
 * (`assess` and `detail`), and then runs without asking again. Undo puts the last tidy-up back, checking each file first.
 */
import os from 'node:os';
import path from 'node:path';
import type { ToolSpec } from '@/lib/agent/providers/types';
import { object, text, type TicTool, type ToolAction, type ToolOutcome } from '../tool';
import { inGitProject, pathProblem, type AskedFor } from '../asked';
import { applyPlan, undoRun, UNDO_DAYS } from './apply';
import { listPlanForFolder, loadPlan, readMeta, runOfPlan, savePlan } from './journal';
import { planDetail, type Plan } from './plan';
import { planFolder } from './planFolder';
import { PUT_BACK_CHOICES, tidyCardText } from './card';
import { createKeepTidy, stopKeepTidy } from './keepTidy';
import { resolveFolder } from './scan';
import { ALREADY_DONE, buttonFor, nameOfPlan, pickPlan } from './pendingPlans';

export interface TidyDeps {
  /** The home folder: refused as a whole, and the base for plain names such as Downloads. */
  home?: string;
  now?: () => number;
}

const failed = (message: string): ToolOutcome => ({ text: message, failed: true, private: true });
const problem = (error: unknown): ToolOutcome => failed(error instanceof Error ? error.message : 'The tidy-up failed.');
const prop = (description: string) => ({ type: 'string', description });

/** The short plan the person reads before the yes: counts and the first examples of each group. */
function previewOf(plan: Plan): string {
  const lines = plan.summary.split('\n').slice(0, 8);
  // A blank line first: under a bullet, the closing sentence would otherwise read as the end of that bullet.
  return [...lines, '', `Nothing is deleted or overwritten. Undo works for ${UNDO_DAYS} days.`].join('\n');
}

/**
 * What a tidy-up acts on, for the person's own words (asked.ts): every file it moves, the folder's name as the person would say it,
 * and what can be taken back (Put back, for 30 days). A move inside a folder at the top of home is judged item by item, so the
 * folder itself is not treated as the thing being moved. A git project, Library or hidden item asks.
 */
export function askedOf(plan: Plan, home: string): AskedFor {
  const moves = [...plan.moves, ...plan.duplicates];
  // A file inside the folder: the walk starts at the folder itself, so a .git in the folder is seen.
  const gitRoot = inGitProject(path.join(plan.root, 'placeholder'), home);
  const problem = moves.map((move) => pathProblem(path.join(plan.root, move.from), { home, isDirectory: move.isDir === true, inGitProject: gitRoot })).find((item) => item !== undefined);
  return { kind: 'move', items: moves.map((move) => path.basename(move.from)), set: path.basename(plan.root), reversible: true, ...(problem ? { problem } : {}) };
}

export function tidyTools(deps: TidyDeps = {}): TicTool[] {
  const home = deps.home ?? os.homedir();
  const now = deps.now ?? (() => Date.now());

  const planSpec: ToolSpec = {
    name: 'tidy_plan',
    description: 'Look at a folder the person names, such as Downloads, and plan a tidy-up: groups, moves, duplicates, renames and what is left alone. Changes nothing. Show the plan, then apply it with tidy_apply only after a yes.',
    inputSchema: object({
      folder: prop('The folder: Downloads, Desktop, Documents, or a path inside the home folder.'),
      leave_out: { type: 'array', items: { type: 'string' }, description: 'Optional. Groups to leave as they are, such as "Photos".' },
      depth: { type: 'integer', minimum: 0, maximum: 3, description: 'Optional. How many folders deep to sort files inside subfolders that stay put. 0 by default.' },
      duplicates: { type: 'string', enum: ['folder', 'trash'], description: 'Optional. Where exact duplicates go: "folder" (the default, a _Duplicates folder) or "trash" (the Mac Trash, never emptied here).' },
      confirm_project: { type: 'boolean', description: 'Optional. Only after Tic said the folder holds project files and the person named it again: true to tidy it anyway.' },
    }, ['folder']),
  };
  const plan: TicTool = {
    spec: planSpec,
    describe: (input) => ({ kind: 'read', target: text(input.folder), preview: `Look at ${text(input.folder)} and plan a tidy-up.` }),
    async run(input) {
      const resolved = resolveFolder(text(input.folder), home);
      if ('error' in resolved) return failed(resolved.error);
      try {
        const leaveOut = Array.isArray(input.leave_out) ? input.leave_out.map((item) => text(item, 40)).filter(Boolean) : text(input.leave_out, 40) ? [text(input.leave_out, 40)] : [];
        const depth = Math.min(3, Math.max(0, Math.floor(Number(input.depth) || 0)));
        const duplicatesTo = input.duplicates === 'trash' ? 'trash' : 'folder';
        const { plan: made } = await planFolder(resolved.root, { now: now(), home, hash: true, leaveOut, depth, duplicatesTo, confirmProject: input.confirm_project === true });
        await savePlan(made);
        // The plan is listed for its folder, not by number: its button names the folder, so no plan number reaches the person or the model.
        const replaced = await listPlanForFolder(made.id, made.root, now());
        const name = await nameOfPlan(made.id, home);
        const note = replaced.length ? `This replaces the earlier plan for ${name}, so its Tidy up button now does this plan.\n` : '';
        return {
          text: note + previewOf(made),
          private: true,
          choices: { options: [buttonFor(name), 'Change something'], multi: false },
        };
      } catch (error) {
        return problem(error);
      }
    },
  };

  const applySpec: ToolSpec = {
    name: 'tidy_apply',
    description: 'Apply the tidy plan the person said yes to. Pass the folder as the button names it, such as "Downloads" for "Tidy up Downloads". Leave the folder out only when one plan waits. Moves and renames only; files that changed since the plan are left as they are and named.',
    inputSchema: object({ folder: prop('The folder as the Tidy up button names it, such as Downloads. Leave out only when one plan waits.') }),
  };
  const apply: TicTool = {
    spec: applySpec,
    describe: (input) => ({ kind: 'move', target: text(input.folder), preview: 'Apply the tidy plan.' }),
    async assess(input): Promise<ToolAction> {
      const picked = await pickPlan(input, home);
      if (!picked.ok) return { kind: 'move', preview: picked.text };
      const found = await loadPlan(picked.planId);
      if (!found) return { kind: 'move', preview: 'No tidy plan waits for that folder.' };
      return { kind: 'move', target: found.root, preview: previewOf(found), asked: askedOf(found, home) };
    },
    async detail(input) {
      const picked = await pickPlan(input, home);
      const found = picked.ok ? await loadPlan(picked.planId) : undefined;
      return found ? planDetail(found, 60) : undefined;
    },
    async run(input) {
      const picked = await pickPlan(input, home);
      // Asking which plan, or saying it is done or missing, moves nothing.
      if (!picked.ok) return { text: picked.text, ...(picked.options ? { choices: { options: picked.options, multi: false } } : {}), private: true };
      const id = picked.planId;
      const found = await loadPlan(id);
      if (!found) return failed('No tidy plan to apply. Plan the folder again.');
      // A second "Tidy up" for a plan already applied does nothing: no new run, no move.
      const earlier = await runOfPlan(id);
      if (earlier && (await readMeta(earlier))?.status !== 'applying') return { text: ALREADY_DONE, private: true };
      try {
        const report = await applyPlan(id, { now: now() });
        const trashed = [...found.duplicates].filter((move) => move.toAbsolute).length;
        const text = tidyCardText({ folder: path.basename(found.root), moved: report.moved, left: report.skipped, trashed: trashed - report.trashFellBack, trashFellBack: report.trashFellBack });
        return { text, choices: { ...PUT_BACK_CHOICES, options: [...PUT_BACK_CHOICES.options] }, private: true };
      } catch (error) {
        // Two presses at once: the one that lost finds the plan already applied, and says so.
        if (await runOfPlan(id)) return { text: ALREADY_DONE, private: true };
        return problem(error);
      }
    },
  };

  const undoSpec: ToolSpec = {
    name: 'tidy_undo',
    description: `Put back the last tidy-up, or the one named. Files changed since, or whose old place is taken, stay where they are and are named. Works for ${UNDO_DAYS} days.`,
    inputSchema: object({ run: prop('Optional. The tidy-up to put back. Leave out for the last one.') }),
  };
  const undo: TicTool = {
    spec: undoSpec,
    describe: () => ({ kind: 'change', preview: 'Put the last tidy-up back.' }),
    async run(input) {
      const runId = text(input.run, 40) || undefined;
      try {
        const report = await undoRun(runId, { now: now() });
        const kept = report.kept.length
          ? ` Left where they are: ${report.kept.slice(0, 10).map((item) => `"${item.name}" (${item.why})`).join('; ')}.`
          : '';
        return { text: `Put back ${report.restored} files.${kept}`, private: true, failed: false };
      } catch (error) {
        return problem(error);
      }
    },
  };

  const keepSpec: ToolSpec = {
    name: 'tidy_keep_tidy',
    description: 'Keep a folder tidy on its own: sort the files that arrive from now on, with the same groups, inside that folder only. Asks once; each run can be undone.',
    inputSchema: object({
      folder: prop('The folder, such as Downloads.'),
      leave_out: { type: 'array', items: { type: 'string' }, description: 'Optional. Groups to leave as they are, such as "Photos".' },
    }, ['folder']),
  };
  const keep: TicTool = {
    spec: keepSpec,
    describe: (input) => ({ kind: 'move', target: text(input.folder), preview: `Keep ${text(input.folder)} tidy on its own.` }),
    async assess(input): Promise<ToolAction> {
      const resolved = resolveFolder(text(input.folder), home);
      const name = 'error' in resolved ? text(input.folder) : resolved.root;
      const leaveOut = Array.isArray(input.leave_out) ? input.leave_out.map((item) => text(item, 40)).filter(Boolean) : [];
      const left = leaveOut.length ? ` Leaving ${leaveOut.join(', ')} as they are.` : '';
      return {
        kind: 'move',
        target: name,
        preview: `Sort new files in ${name} on its own, inside that folder only, with the same groups.${left} Files already there stay. Each run can be undone for ${UNDO_DAYS} days.`,
      };
    },
    async run(input) {
      const resolved = resolveFolder(text(input.folder), home);
      if ('error' in resolved) return failed(resolved.error);
      try {
        const leaveOut = Array.isArray(input.leave_out) ? input.leave_out.map((item) => text(item, 40)).filter(Boolean) : [];
        const rule = await createKeepTidy(resolved.root, leaveOut, home, now());
        return { text: `Keeping ${rule.root} tidy. Rule ${rule.id}: only files that arrive from now on are sorted.`, private: true };
      } catch (error) {
        return problem(error);
      }
    },
  };

  const stopSpec: ToolSpec = {
    name: 'tidy_keep_tidy_stop',
    description: 'Stop a keep-tidy rule by its id. Files it already sorted stay where they are and can still be put back.',
    inputSchema: object({ rule: prop('The rule id.') }, ['rule']),
  };
  const stop: TicTool = {
    spec: stopSpec,
    describe: () => ({ kind: 'change', preview: 'Stop keeping the folder tidy.' }),
    async run(input) {
      const stopped = await stopKeepTidy(text(input.rule, 16));
      return stopped ? { text: 'Stopped. Files it sorted are unchanged.' } : failed('No keep-tidy rule with that id.');
    },
  };

  return [plan, apply, undo, keep, stop];
}
