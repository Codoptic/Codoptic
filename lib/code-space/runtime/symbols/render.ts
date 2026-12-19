import { definitionWeight, isTestPath, rankFiles } from './rank';
import type { Definition, FileTags } from './tags';

export interface RenderOptions {
  /** Approximate token budget for the whole map (about four characters per token). */
  budgetTokens: number;
  /** Paths and identifiers the task is about. */
  focus?: string[];
  /** Show only files under this folder. */
  pathPrefix?: string;
}

export interface RenderedMap {
  text: string;
  files: number;
  symbols: number;
  matchedFocus: string[];
}

interface Candidate {
  file: string;
  def: Definition;
  score: number;
}

const MAX_DEFS_PER_FILE = 12;

function resolveFocus(tags: Map<string, FileTags>, focus: string[]): { files: string[]; names: Set<string> } {
  const files = new Set<string>();
  const names = new Set<string>();
  const paths = [...tags.keys()];
  for (const raw of focus) {
    const item = raw.trim();
    if (!item) continue;
    const asPath = item.replace(/^\.\//, '');
    const matchedPaths = paths.filter((file) => file === asPath || file.endsWith(`/${asPath}`) || (asPath.endsWith('/') && file.startsWith(asPath)));
    if (matchedPaths.length) for (const file of matchedPaths) files.add(file);
    else names.add(item);
  }
  // A focus identifier points at the files that define it.
  for (const [file, fileTags] of tags) if (fileTags.defs.some((def) => names.has(def.name))) files.add(file);
  return { files: [...files], names };
}

export function renderRepoMap(tags: Map<string, FileTags>, options: RenderOptions): RenderedMap {
  const prefix = options.pathPrefix ? options.pathPrefix.replace(/^\.\//, '').replace(/\/?$/, '/') : '';
  const focusPaths = (options.focus ?? []).map((item) => item.trim().replace(/^\.\//, '')).filter(Boolean);
  // Tests are left out of the outline unless the task names one or points at a folder that holds them.
  const wantsTests = Boolean(prefix && isTestPath(prefix)) || focusPaths.some((item) => isTestPath(item));
  const visible = new Map([...tags].filter(([file, value]) => (!prefix || file.startsWith(prefix)) && value.defs.length > 0 && (wantsTests || !isTestPath(file))));
  if (!visible.size) return { text: '', files: 0, symbols: 0, matchedFocus: [] };
  const focus = resolveFocus(tags, options.focus ?? []);
  const { fileRank, incoming } = rankFiles({ tags, focusFiles: focus.files });

  const candidates: Candidate[] = [];
  for (const [file, value] of visible) {
    const rank = fileRank.get(file) ?? 0;
    const used = incoming.get(file);
    const perFile = value.defs
      .map((def) => ({ file, def, score: rank * definitionWeight(def, used?.get(def.name) ?? 0) * (focus.names.has(def.name) ? 50 : 1) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_DEFS_PER_FILE);
    candidates.push(...perFile);
  }
  candidates.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file) || a.def.line - b.def.line);

  const render = (count: number): string => {
    const chosen = new Map<string, Definition[]>();
    for (const candidate of candidates.slice(0, count)) chosen.set(candidate.file, [...(chosen.get(candidate.file) ?? []), candidate.def]);
    return [...chosen.entries()]
      .sort((a, b) => (fileRank.get(b[0]) ?? 0) - (fileRank.get(a[0]) ?? 0) || a[0].localeCompare(b[0]))
      .map(([file, defs]) => `${file}\n${defs.sort((a, b) => a.line - b.line).map((def) => `  ${String(def.line).padStart(4)}  ${def.signature}`).join('\n')}`)
      .join('\n');
  };

  const budgetChars = Math.max(200, options.budgetTokens * 4);
  let low = 1;
  let high = candidates.length;
  let best = 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (render(mid).length <= budgetChars) {
      best = mid;
      low = mid + 1;
    } else high = mid - 1;
  }
  const text = render(best);
  const shown = new Set(candidates.slice(0, best).map((candidate) => candidate.file));
  return { text, files: shown.size, symbols: best, matchedFocus: [...focus.names].filter((name) => candidates.slice(0, best).some((candidate) => candidate.def.name === name)) };
}
