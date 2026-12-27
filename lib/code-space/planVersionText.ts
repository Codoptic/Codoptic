/**
 * Pure text helpers for plan versions (no file access), so the page can use them too.
 */
export interface PlanVersionChanges {
  /** Lines in the new version that the earlier one did not have (counted as a multiset, so a repeated line counts). */
  added: number;
  /** Lines the earlier version had that the new one drops. */
  removed: number;
  /** Titles of the `##` sections whose text differs, or that were added or removed. */
  sectionsChanged: string[];
}

/** One line for the answer and the version list: what a revision changed. */
export function describePlanChanges(changes: PlanVersionChanges | undefined): string {
  if (!changes) return 'First version of this plan.';
  if (!changes.added && !changes.removed) return 'No lines changed.';
  const sections = changes.sectionsChanged.length ? `; sections changed: ${changes.sectionsChanged.join(', ')}` : '';
  return `+${changes.added} / −${changes.removed} lines${sections}.`;
}

/** Line and section counts between two versions of a plan. Blank lines and whitespace at line ends are ignored. */
export function diffPlanMarkdown(previous: string, next: string): PlanVersionChanges {
  const count = (text: string) => {
    const map = new Map<string, number>();
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (line) map.set(line, (map.get(line) ?? 0) + 1);
    }
    return map;
  };
  const before = count(previous);
  const after = count(next);
  let added = 0;
  let removed = 0;
  for (const [line, times] of after) added += Math.max(0, times - (before.get(line) ?? 0));
  for (const [line, times] of before) removed += Math.max(0, times - (after.get(line) ?? 0));
  const sections = (text: string) => {
    const map = new Map<string, string>();
    let title = '';
    let body: string[] = [];
    const flush = () => {
      if (title) map.set(title, body.join('\n').trim());
    };
    for (const line of text.split(/\r?\n/)) {
      const heading = /^##\s+(.+?)\s*$/.exec(line);
      if (heading && !/^###/.test(line)) {
        flush();
        title = heading[1]!;
        body = [];
      } else {
        body.push(line);
      }
    }
    flush();
    return map;
  };
  const oldSections = sections(previous);
  const newSections = sections(next);
  const sectionsChanged = new Set<string>();
  for (const [title, body] of newSections) if (oldSections.get(title) !== body) sectionsChanged.add(title);
  for (const title of oldSections.keys()) if (!newSections.has(title)) sectionsChanged.add(title);
  return { added, removed, sectionsChanged: [...sectionsChanged] };
}

const MAX_STEP_TITLE = 120;

/**
 * The steps a person can comment on: the milestones, as `###` headings or (what the models write in practice) as a numbered
 * list. A plan without that section has each `###` heading as a step. With neither, the comment covers the whole plan.
 */
export function planSteps(markdown: string): Array<{ index: number; title: string }> {
  const lines = markdown.split(/\r?\n/);
  const headingsIn = (part: string[]) => part.flatMap((line) => /^###\s+(.+?)\s*$/.exec(line)?.[1] ?? []);
  const start = lines.findIndex((line) => /^##\s+Implementation Milestones\s*$/i.test(line));
  const end = start < 0 ? -1 : lines.findIndex((line, index) => index > start && /^##\s/.test(line));
  const milestones = start < 0 ? [] : lines.slice(start + 1, end < 0 ? undefined : end);
  // The milestones say what the steps are. Other sections have ### headings too ("Assumptions"), so those count only without any.
  const titles = [headingsIn(milestones), milestones.flatMap((line) => /^\d+[.)]\s+(.+?)\s*$/.exec(line)?.[1] ?? []), headingsIn(lines)].find((found) => found.length) ?? [];
  return titles.map((title, index) => ({ index, title: shortTitle(title.replace(/[`*_]/g, '')) }));
}

function shortTitle(title: string): string {
  return title.length > MAX_STEP_TITLE ? `${title.slice(0, MAX_STEP_TITLE - 1).trimEnd()}…` : title;
}
