/**
 * The mission document: what a goal is held to, written into the project before the first change so the person can read, correct and
 * keep it. The goal's record holds the same facts for the run; this file is how they look and how the person changes them.
 */

export const MISSION_DIR = '.codoptic/missions';

export interface MissionCheck {
  /** One shell line. */
  command: string;
  by: 'project' | 'agent' | 'person';
  /** What the project's own script ran when the check was agreed: a check that quietly runs less is not the same check. */
  script?: string;
  last?: { at: number; result: 'passed' | 'failed' | 'failed before too' | 'not run' };
  /** The result of a check made in a copy while the agent works. Not the goal's result: the judge and the final check write `last`. */
  inCopy?: { at: number; result: 'passed' | 'failed' | 'not run'; unchecked?: boolean };
}
/** Something found on the way that has to be done, or dropped with a reason, before the goal can be met. */
export interface MissionItem { text: string; state: 'open' | 'done' | 'dropped'; why?: string }
export interface MissionRound {
  n: number;
  at: number;
  ms: number;
  shown: number;
  of: number;
  failed: string[];
  files: number;
  /** What is still missing, or what settled it. */
  note: string;
}
export interface GoalMission {
  /** Project-relative. Absent when the project's folder could not take the file. */
  file?: string;
  /** Whether the person's words ask for the project's tests to pass, asked once when a check first needs it. */
  askedTests?: { asks: boolean; quote: string | null };
  /** The text as Codoptic last wrote it: anything else in the file is the person's. */
  written?: string;
  checks: MissionCheck[];
  outOfScope: string[];
  items: MissionItem[];
  rounds: MissionRound[];
  roundCount: number;
  /** The points of "Done when" the last round did not show, by number. */
  unmet?: number[];
  /** The last look before the end was taken, and nothing was added since. */
  looked?: boolean;
  /** Files a check reads, as they were when the check was agreed. A change by this work is put back. */
  frozen?: Record<string, { hash: string; body: string }>;
}

const ROUNDS_SHOWN = 40;
const line = (text: string, max = 600) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};
const two = (value: number) => String(value).padStart(2, '0');
const stamp = (at: number) => {
  const date = new Date(at);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
};
const span = (ms: number) => (ms < 90_000 ? `${Math.round(ms / 1000)} s` : ms < 90 * 60_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`);

export function missionTitle(condition: string): string {
  return line(condition.split('\n').find((item) => item.trim())?.replace(/^#+\s*/, '') ?? 'Goal', 80);
}

export function missionFileName(condition: string, at: number): string {
  const slug = missionTitle(condition).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
  return `${stamp(at).slice(0, 10)}-${slug || 'goal'}`;
}

export interface MissionFacts {
  condition: string;
  createdAt: number;
  status: string;
  doneWhen: string[];
  /** Results the independent check looks for by calling the code. */
  examples: string[];
  decisions: string[];
  mission: GoalMission;
}

export function renderMission({ condition, createdAt, status, doneWhen, examples, decisions, mission }: MissionFacts): string {
  const judged = mission.unmet !== undefined;
  const unmet = new Set(mission.unmet);
  const list = (items: string[], none: string) => (items.length ? items.join('\n') : none);
  return `# Mission: ${missionTitle(condition)}

Started ${stamp(createdAt)}. Status: ${status}.

You can edit "Done when", "Checks" and "Out of scope" here; the run reads them before its next round. The agent can add to them, not remove or loosen them. Codoptic writes the rest.

## Goal

${condition.trim().split('\n').map((item) => `> ${item}`.trimEnd()).join('\n')}

## Done when

${list(doneWhen.map((item, index) => `- [${judged && !unmet.has(index + 1) ? 'x' : ' '}] R${index + 1}. ${line(item)}`), '- [ ] The goal above holds.')}

## Checks

Codoptic runs these itself after each round.

${list(mission.checks.map((check) => `- [${check.last?.result === 'passed' ? 'x' : ' '}] \`${check.command}\`${check.last ? ` (${check.last.result}, ${stamp(check.last.at)})` : ''}`), 'None: this project has no test, lint or build command yet.')}

## Out of scope

${list(mission.outOfScope.map((item) => `- ${line(item)}`), 'Nothing named.')}
${examples.length ? `
## Also checked by calling the result

${examples.map((item) => `- ${line(item)}`).join('\n')}
` : ''}
## Decisions

${list(decisions.map((item) => `- ${line(item)}`), 'None yet.')}

## Found on the way

${list(mission.items.map((item) => `- [${item.state === 'open' ? ' ' : 'x'}] ${line(item.text)}${item.state === 'dropped' ? ` (dropped: ${line(item.why ?? '', 200)})` : ''}`), 'Nothing yet.')}

## Rounds

${list(mission.rounds.slice(-ROUNDS_SHOWN).reverse().map((round) => `- **${round.n}** ${stamp(round.at)}, ${span(round.ms)}: ${round.of ? `${round.shown} of ${round.of} shown, ` : ''}${round.failed.length ? `failed ${round.failed.map((item) => `\`${item}\``).join(', ')}, ` : ''}${round.files} ${round.files === 1 ? 'file' : 'files'} changed so far. ${line(round.note, 400)}`), 'The first one is under way.')}
`;
}

/** The three lists the person may edit, read back from the file. Null when a heading is gone: an unreadable file changes nothing. */
export function readMission(text: string): { doneWhen: string[]; checks: string[]; outOfScope: string[] } | null {
  const section = (name: string): string[] | null => {
    const found = new RegExp(`^## ${name}[ \\t]*\\r?\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm').exec(text);
    return found ? found[1]!.split(/\r?\n/).filter((item) => /^\s*[-*] /.test(item)).map((item) => item.replace(/^\s*[-*] (?:\[[ xX]?\] ?)?/, '').trim()).filter(Boolean) : null;
  };
  const [doneWhen, checks, outOfScope] = [section('Done when'), section('Checks'), section('Out of scope')];
  if (!doneWhen || !checks || !outOfScope) return null;
  return {
    doneWhen: doneWhen.map((item) => item.replace(/^R\d+\.\s*/, '')),
    // A command is what stands between the backticks; someone who types a bare one means it too.
    checks: checks.map((item) => /^`([^`]+)`/.exec(item)?.[1] ?? item).map((item) => item.trim()).filter(Boolean),
    outOfScope,
  };
}
