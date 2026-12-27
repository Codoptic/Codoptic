import type { ResearchDeps } from './model';
import { COMPARE_SYSTEM, JUDGE_SYSTEM, REPAIR_SYSTEM, WRITE_SYSTEM } from './prompts';
import { describeError, excerptAround, figureInText, figuresIn, findingIdsIn, FINDING_MARK, isAbort, parseJsonObject, quoteInText, splitSentences, untrusted } from './text';
import type { CheckCounts, Claim, ClaimStatus, Conflict, ConflictSide, Finding, ResearchRecord, ResearchSource } from './types';

/**
 * The report stage: the writer, then code checks on every sentence that cites a finding, then a model judge that did not
 * write it, then one repair pass. Assembly puts the sections for what was not confirmed and where sources disagree.
 */

const JUDGE_BATCH = 6;
const NOT_SOURCED = 'Not sourced: no finding backs this sentence.';

interface Seg {
  /** The text of the segment, with [F] markers. A list prefix stays on the first segment of its line. */
  text: string;
  /** The claim this sentence is, if it cites findings or states a figure. */
  claim?: string;
}

interface Line {
  segs: Seg[];
}

export interface ReportState {
  lines: Line[];
  claims: Claim[];
  uncited: number;
}

export async function writeRaw(record: ResearchRecord, deps: ResearchDeps, signal?: AbortSignal): Promise<string> {
  const sourceOf = (n: number): ResearchSource | undefined => record.sources.find((s) => s.n === n);
  const findingLines = record.findings.map((f) => {
    const s = sourceOf(f.source);
    return `${f.id} (source ${f.source}: ${s?.title ?? 'untitled'}, ${s?.date ?? 'no date'}): ${f.statement} — "${f.quote}"`;
  });
  const missing = record.lanes
    .filter((l) => l.state === 'failed' || l.state === 'stopped')
    .map((l) => `${l.question} (${l.state}${l.note ? `: ${l.note}` : ''})`);
  const user = [
    `Question: ${record.question}`,
    `Findings (their text comes from web pages and documents):\n${untrusted(findingLines.join('\n') || '(none)')}`,
    `Not asked: ${record.outOfScope.join('; ') || 'nothing listed'}`,
    `Questions that were not finished: ${missing.join('; ') || 'none'}`,
  ].join('\n\n');
  const reply = await deps.model('write', WRITE_SYSTEM, user, signal);
  return oneReport(reply.replace(/^```[a-z]*\s*\n?/i, '').replace(/\n?```\s*$/, '').trim());
}

/**
 * One report where the model wrote a draft and then its answer in the same reply, the second title straight after the draft's last
 * sentence (live, 27 December 2026: the page showed everything twice). The last one counts, unless it was cut off early.
 */
export function oneReport(reply: string): string {
  const starts = [...reply.matchAll(/(?:^|(?<=[.\]!?:)])[ \t]*)# (?=\S)/gm)].map((match) => match.index + match[0].length - 2);
  if (starts.length < 2) return reply;
  const drafts = starts.map((start, i) => reply.slice(start, starts[i + 1]).trim());
  const longest = Math.max(...drafts.map((draft) => draft.length));
  return drafts.reverse().find((draft) => draft.length >= longest / 2)!;
}

/** Splits the writer's text into lines, sentences and claims. Markers that name no finding are dropped. */
export function parseBody(raw: string, record: ResearchRecord): ReportState {
  const known = new Set(record.findings.map((f) => f.id));
  const claims: Claim[] = [];
  let uncited = 0;
  let notCovered = false;
  const lines: Line[] = raw.split('\n').map((line): Line => {
    if (!line.trim()) return { segs: [] };
    if (/^\s*#/.test(line)) notCovered = /^\s*#+\s*not covered\s*$/i.test(line);
    // What the findings leave out is not a statement of fact, so there is nothing to check it against.
    if (notCovered) return { segs: [{ text: line.replace(FINDING_MARK, '').trimEnd() }] };
    const m = line.match(/^(\s*(?:[-*+]|\d+\.)\s+)?(.*)$/);
    const prefix = m?.[1] ?? '';
    const body = m?.[2] ?? line;
    if (/^\s*#/.test(line)) return { segs: [{ text: line }] };
    const segs: Seg[] = splitSentences(body).map((raw, i) => {
      const sentence = raw.replace(FINDING_MARK, (mark) => (known.has(`F${mark.slice(2, -1)}`) ? mark : '')).replace(/\s{2,}/g, ' ').trim();
      const text = (i === 0 ? prefix : '') + sentence;
      const ids = findingIdsIn(sentence).filter((id) => known.has(id));
      if (ids.length) {
        const claim = newClaim(claims, sentence, ids, record);
        return { text, claim: claim.id };
      }
      if (figuresIn(sentence).length) {
        const claim = newClaim(claims, sentence, [], record);
        claim.status = 'not_supported';
        claim.inBody = false;
        claim.note = 'A figure with no source. Removed.';
        return { text, claim: claim.id };
      }
      // No finding backs it and it states no figure: kept, but marked as not sourced, and listed under what could not be confirmed.
      uncited++;
      const claim = newClaim(claims, sentence, [], record);
      claim.note = NOT_SOURCED;
      return { text, claim: claim.id };
    });
    return { segs: segs.length ? segs : [{ text: prefix }] };
  });
  return { lines, claims, uncited };
}

function newClaim(claims: Claim[], sentence: string, ids: string[], record: ResearchRecord): Claim {
  const citations = [...new Set(ids.map((id) => record.findings.find((f) => f.id === id)?.source ?? 0).filter((n) => n > 0))].sort((a, b) => a - b);
  const claim: Claim = { id: `c${claims.length + 1}`, text: sentence, citations, findings: ids, status: 'unchecked', inBody: true };
  claims.push(claim);
  return claim;
}

/** Code checks: every quote is in the stored text, and every figure is in a cited passage. */
export function codeCheck(sentence: string, findingIds: string[], record: ResearchRecord): string | null {
  const cited = findingIds.map((id) => record.findings.find((f) => f.id === id)).filter((f): f is Finding => Boolean(f));
  const passages = cited.map((f) => record.sources.find((s) => s.n === f.source)?.passages ?? '');
  for (const f of cited) {
    if (!quoteInText(f.quote, passages[cited.indexOf(f)] ?? '')) return `The quote from source ${f.source} is not in the stored page text.`;
  }
  for (const figure of figuresIn(sentence)) {
    const found = passages.some((p) => figureInText(figure, p)) || cited.some((f) => figureInText(figure, f.quote));
    if (!found) return `The figure ${figure} is not in the cited passage.`;
  }
  return null;
}

/** The judge sees only the claims and the passages they cite. */
async function judgeBatch(claims: Claim[], record: ResearchRecord, deps: ResearchDeps, signal?: AbortSignal): Promise<Map<string, { verdict: string; note: string }>> {
  const blocks = claims.map((claim) => {
    const plain = claim.text.replace(/\[\d+\]/g, '').trim();
    const passages = claim.citations.map((n) => {
      const source = record.sources.find((s) => s.n === n);
      const quotes = claim.findings.map((id) => record.findings.find((f) => f.id === id)).filter((f): f is Finding => Boolean(f) && f!.source === n).map((f) => f.quote);
      return `Source [${n}] ${source?.title ?? ''}\n${untrusted(excerptAround(source?.passages ?? '', quotes))}`;
    });
    return `Claim ${claim.id}: ${plain}\n${passages.join('\n')}`;
  });
  const reply = await deps.model('judge', JUDGE_SYSTEM, blocks.join('\n\n---\n\n'), signal);
  const parsed = parseJsonObject(reply);
  const out = new Map<string, { verdict: string; note: string }>();
  for (const item of Array.isArray(parsed?.verdicts) ? parsed.verdicts : []) {
    const v = item as Record<string, unknown>;
    if (typeof v.id === 'string' && typeof v.verdict === 'string') out.set(v.id, { verdict: v.verdict, note: typeof v.note === 'string' ? v.note.slice(0, 200) : '' });
  }
  return out;
}

function applyVerdict(claim: Claim, verdict: string | undefined, note: string): void {
  const map: Record<string, ClaimStatus> = { supported: 'supported', partly: 'partly', not_supported: 'not_supported', contradicted: 'contradicted' };
  const status = verdict ? map[verdict] : undefined;
  if (!status) {
    claim.note = 'Not judged. The judge did not give a verdict for this claim.';
    return;
  }
  claim.status = status;
  claim.note = note || undefined;
  claim.inBody = status === 'supported' || status === 'partly';
}

async function judgeAll(claims: Claim[], record: ResearchRecord, deps: ResearchDeps, signal?: AbortSignal): Promise<void> {
  const batches: Claim[][] = [];
  for (let i = 0; i < claims.length; i += JUDGE_BATCH) batches.push(claims.slice(i, i + JUDGE_BATCH));
  await Promise.all(batches.map(async (batch) => {
    let verdicts: Map<string, { verdict: string; note: string }>;
    try {
      verdicts = await judgeBatch(batch, record, deps, signal);
    } catch (err) {
      if (isAbort(err)) throw err;
      for (const claim of batch) claim.note = `Not judged: ${describeError(err)}`;
      return;
    }
    for (const claim of batch) {
      const v = verdicts.get(claim.id);
      applyVerdict(claim, v?.verdict, v?.note ?? '');
    }
  }));
}

/**
 * Runs the code checks, then the judge, then one repair pass for claims the judge does not support. Each claim ends with a
 * status; claims that fail go out of the body and are listed under what was not confirmed or where sources disagree.
 */
export async function checkClaims(state: ReportState, record: ResearchRecord, deps: ResearchDeps, signal?: AbortSignal): Promise<void> {
  const open: Claim[] = [];
  for (const claim of state.claims) {
    if (!claim.inBody && claim.status === 'not_supported') continue; // a figure with no source, already decided
    if (!claim.findings.length) continue; // not sourced, already marked when the report was parsed
    const problem = codeCheck(claim.text, claim.findings, record);
    if (problem) {
      claim.status = 'not_supported';
      claim.inBody = false;
      claim.note = problem;
    } else open.push(claim);
  }
  await judgeAll(open, record, deps, signal);

  const toRepair = state.claims.filter((c) => c.status === 'not_supported' && c.findings.length > 0 && !c.note?.startsWith('Not judged'));
  await Promise.all(toRepair.map((claim) => repairOne(claim, around(state, claim.id), record, deps, signal)));
}

/** The heading a sentence stands under and the sentences near it, so a rewrite still fits there. */
function around(state: ReportState, claimId: string): string {
  const at = state.lines.findIndex((line) => line.segs.some((seg) => seg.claim === claimId));
  let heading = at;
  while (heading > 0 && !/^\s*#/.test(state.lines[heading]?.segs[0]?.text ?? '')) heading -= 1;
  const text = (line: Line | undefined) => (line?.segs ?? []).filter((seg) => seg.claim !== claimId).map((seg) => seg.text).join(' ');
  return [text(state.lines[heading]), ...state.lines.slice(Math.max(heading + 1, at - 3), at + 4).map(text)].filter(Boolean).join('\n');
}

async function repairOne(claim: Claim, place: string, record: ResearchRecord, deps: ResearchDeps, signal?: AbortSignal): Promise<void> {
  const listed = record.findings.map((f) => `${f.id} (source ${f.source}): ${f.statement} — "${f.quote}"`).join('\n');
  const user = `Sentence: ${claim.text}\n\nIts section and the sentences around it:\n${place}\n\nFindings:\n${untrusted(listed)}`;
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = parseJsonObject(await deps.model('repair', REPAIR_SYSTEM, user, signal));
  } catch (err) {
    if (isAbort(err)) throw err;
    return;
  }
  // A removal keeps the reason the check found, which says what is wrong with the sentence.
  if (!parsed || parsed.remove === true || typeof parsed.text !== 'string') return;
  const ids = findingIdsIn(parsed.text).filter((id) => record.findings.some((f) => f.id === id));
  if (!ids.length) return;
  const rewritten: Claim = { ...claim, text: parsed.text.trim(), findings: ids, citations: [...new Set(ids.map((id) => record.findings.find((f) => f.id === id)!.source))].sort((a, b) => a - b) };
  if (codeCheck(rewritten.text, ids, record)) return;
  await judgeAll([rewritten], record, deps, signal);
  if (rewritten.status === 'supported' || rewritten.status === 'partly') {
    claim.text = rewritten.text;
    claim.findings = rewritten.findings;
    claim.citations = rewritten.citations;
    claim.status = 'repaired';
    claim.inBody = true;
    claim.note = 'Rewritten from the findings.';
  } else {
    claim.note = 'Rewritten, but the sources still do not support it. Removed.';
  }
}

/** The sentence with [n] for each cited source, placed before its full stop. */
export function renderSentence(text: string, record: ResearchRecord): string {
  const nums = [...new Set(findingIdsIn(text).map((id) => record.findings.find((f) => f.id === id)?.source).filter((n): n is number => typeof n === 'number'))].sort((a, b) => a - b);
  const base = text.replace(FINDING_MARK, '').replace(/\s+([.,;:!?])/g, '$1').replace(/\s{2,}/g, ' ').trim();
  const core = base.replace(/[.!?]$/, '').trimEnd();
  const tail = base.slice(core.length);
  return nums.length ? `${core} ${nums.map((n) => `[${n}]`).join('')}${tail}` : base;
}

export function counts(state: ReportState, uncited: number): CheckCounts {
  const by = (status: ClaimStatus) => state.claims.filter((c) => c.status === status).length;
  return {
    checked: state.claims.filter((c) => c.findings.length > 0).length,
    supported: by('supported'),
    partly: by('partly'),
    repaired: by('repaired'),
    notSupported: by('not_supported'),
    contradicted: by('contradicted'),
    removed: state.claims.filter((c) => !c.inBody).length,
    uncited,
  };
}

/** Writes the Markdown body (claims rendered, removed ones dropped) and the two markers the UI reads. */
export function assemble(state: ReportState, record: ResearchRecord): { body: string; marked: string } {
  const plainLines: string[] = [];
  const markedLines: string[] = [];
  for (const line of state.lines) {
    if (!line.segs.length) {
      plainLines.push('');
      markedLines.push('');
      continue;
    }
    const plain: string[] = [];
    const marked: string[] = [];
    for (const seg of line.segs) {
      const claim = seg.claim ? state.claims.find((c) => c.id === seg.claim) : undefined;
      if (claim && !claim.inBody) continue;
      if (claim) {
        const prefix = seg.text.match(/^(\s*(?:[-*+]|\d+\.)\s+)/)?.[1] ?? '';
        const rendered = `${prefix}${renderSentence(claim.text, record)}`;
        plain.push(rendered);
        marked.push(`${rendered} {{claim:${claim.id}}}`);
      } else {
        plain.push(seg.text);
        marked.push(seg.text);
      }
    }
    plainLines.push(plain.filter((s) => s.length).join(' '));
    markedLines.push(marked.filter((s) => s.length).join(' '));
  }
  return { body: collapse(withoutEmptySections(plainLines)), marked: collapse(withoutEmptySections(markedLines)) };
}

/** A heading whose every sentence was removed would promise something that is not there. */
function withoutEmptySections(lines: string[]): string[] {
  return lines.filter((line, i) => {
    if (!/^##\s/.test(line)) return true;
    const next = lines.slice(i + 1).find((item) => item.trim());
    return next !== undefined && !/^##\s/.test(next);
  });
}

function collapse(lines: string[]): string {
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const MAX_COMPARED = 60;
const MAX_CONFLICTS = 10;

/**
 * Asks the model which findings from different sources disagree. The reply is checked before anything is kept: each id must
 * be a stored finding that gives the value the model read in it, the two sides must come from different sources, and each quote must be in its source's stored text.
 */
export async function compareFindings(record: ResearchRecord, deps: ResearchDeps, signal?: AbortSignal): Promise<Conflict[]> {
  if (new Set(record.findings.map((f) => f.source)).size < 2) return [];
  const listed = record.findings.slice(0, MAX_COMPARED).map((f) => {
    const s = record.sources.find((x) => x.n === f.source);
    return `${f.id} (source ${f.source}: ${s?.title ?? 'untitled'}, ${s?.date ?? 'no date'}): ${f.statement}`;
  });
  const user = `Question: ${record.question}\n\nFindings:\n${untrusted(listed.join('\n'))}`;
  return checkedConflicts(parseJsonObject(await deps.model('compare', COMPARE_SYSTEM, user, signal)), record);
}

/** Keeps only the disagreements the stored findings and page texts back. Anything else the model said is dropped. */
export function checkedConflicts(parsed: Record<string, unknown> | null, record: ResearchRecord): Conflict[] {
  const out: Conflict[] = [];
  const seen = new Set<string>();
  const items: unknown[] = Array.isArray(parsed?.conflicts) ? parsed.conflicts : [];
  for (const item of items) {
    if (out.length >= MAX_CONFLICTS) break;
    const v = (item ?? {}) as Record<string, unknown>;
    const a = findingNamed(record, v.a);
    const b = findingNamed(record, v.b);
    if (!a || !b || a.id === b.id || a.source === b.source) continue;
    const key = [a.id, b.id].sort().join('|');
    if (seen.has(key)) continue;
    // Its own answer to whether both measure one thing: the Ming wall was set against the whole wall.
    if (v.same === false) continue;
    if (!states(a, v.aValue) || !states(b, v.bValue) || String(v.aValue).trim() === String(v.bValue).trim()) continue;
    const question = typeof v.question === 'string' ? v.question.trim().slice(0, 200) : '';
    const sideA = sideOf(a, record);
    const sideB = sideOf(b, record);
    if (!question || !sideA || !sideB) continue;
    seen.add(key);
    // Read from the report, not asked of the model, which has not seen it: the side its text rests on, when that is only one.
    const used = [a, b].filter((f) => record.claims.some((claim) => claim.inBody && claim.findings.includes(f.id)));
    const follow = used.length === 1 ? used[0]!.id : null;
    const why = typeof v.why === 'string' && (v.follow === follow || (!follow && v.follow === 'none')) ? v.why.trim().slice(0, 300) : '';
    out.push({ id: `D${out.length + 1}`, question, sides: [sideA, sideB], follow, why });
  }
  return out;
}

/** Whether the finding gives this value: a line that only names a source was once set against a figure. */
function states(f: Finding, value: unknown): boolean {
  if (typeof value !== 'string' || !value.trim()) return false;
  return figuresIn(value).every((figure) => figureInText(figure, f.statement) || figureInText(figure, f.quote));
}

function findingNamed(record: ResearchRecord, id: unknown): Finding | undefined {
  return typeof id === 'string' ? record.findings.find((f) => f.id === id) : undefined;
}

function sideOf(f: Finding, record: ResearchRecord): ConflictSide | null {
  const source = record.sources.find((s) => s.n === f.source);
  if (!source || !quoteInText(f.quote, source.passages)) return null;
  return { finding: f.id, source: f.source, statement: f.statement, quote: f.quote };
}

/** One disagreement as a line: both values with their sources and dates, then what the report follows or that it is open. */
function conflictLine(c: Conflict, record: ResearchRecord): string {
  const side = (s: ConflictSide) => {
    const date = record.sources.find((x) => x.n === s.source)?.date ?? 'no date';
    return `${s.statement} [${s.source}] (${date})`;
  };
  const [a, b] = c.sides;
  const verdict = c.follow
    ? `The report follows source ${c.sides.find((s) => s.finding === c.follow)?.source}${c.why ? `: ${c.why}` : ''}`
    : `Left open${c.why ? `: ${c.why}` : ''}`;
  return `- ${c.question}: ${side(a)} against ${side(b)}. ${verdict}.`;
}

/** Text from elsewhere closed with one full stop. */
const closed = (text: string): string => `${text.trim().replace(/[.\s]+$/, '')}.`;

/** Sections placed after the body: what was not confirmed, where sources disagree, and the source list. */
export function sections(record: ResearchRecord, state: ReportState | null, stopped: boolean): { plain: string; marked: string } {
  const unconfirmed: string[] = [];
  const disagree: string[] = [];
  for (const c of record.conflicts ?? []) disagree.push(conflictLine(c, record));
  for (const claim of state?.claims ?? []) {
    if (claim.status === 'contradicted') disagree.push(`- ${renderSentence(claim.text, record)} The sources differ: ${claim.note ?? 'see the sources'}. ${datedCitations(claim.citations, record)}`);
    else if (!claim.inBody) unconfirmed.push(`- ${renderSentence(claim.text, record)} ${claim.note ? `(${claim.note})` : '(not supported by the sources)'}`);
    else if (claim.status === 'unchecked') unconfirmed.push(`- ${renderSentence(claim.text, record)} (${claim.findings.length ? 'not checked: the check stopped before it' : 'not sourced: no finding backs this sentence'})`);
  }
  for (const lane of record.lanes) {
    if (lane.state === 'failed') unconfirmed.push(`- The question "${lane.question}" could not be answered: ${closed(lane.note ?? 'unknown error')}`);
    if (lane.state === 'stopped' || (lane.state === 'queued' && stopped)) unconfirmed.push(`- The question "${lane.question}" was stopped before it finished.`);
  }
  for (const s of record.sources) if (s.status === 'unreadable') unconfirmed.push(`- [${s.n}] ${s.title} could not be read${s.error ? `: ${closed(s.error)}` : '.'}`);
  // Pages that were only found, never read, back nothing in the report.
  const list = record.sources.filter((s) => s.status === 'read').map((s) => `${s.n}. ${s.title} — ${s.address} — ${s.date ?? 'no date'}${s.truncated ? ' — cut short: only the start of the page was read' : ''}`);
  const parts: string[] = [];
  if (unconfirmed.length) parts.push(`## Could not confirm\n${unconfirmed.join('\n')}`);
  if (disagree.length) parts.push(`## Sources disagree\n${disagree.join('\n')}`);
  if (list.length) parts.push(`## Sources\n${list.join('\n')}`);
  const text = parts.join('\n\n');
  return { plain: text, marked: text };
}

function datedCitations(citations: number[], record: ResearchRecord): string {
  return citations
    .map((n) => {
      const s = record.sources.find((x) => x.n === n);
      return `[${n}] (${s?.date ?? 'no date'})`;
    })
    .join(' ');
}

/** The report when no checked report exists: what was found, grouped by lane, with nothing claimed beyond it. */
export function partialReport(record: ResearchRecord, reason: string): { plain: string; marked: string } {
  const out: string[] = [`# ${record.question}`, '', `> ${reason} These findings are not checked.`, ''];
  for (const lane of record.lanes) {
    const found = record.findings.filter((f) => f.lane === lane.id);
    out.push(`### ${lane.question}`);
    if (!found.length) out.push(lane.state === 'failed' ? `Failed: ${lane.note ?? 'unknown error'}.` : 'Nothing found yet.');
    for (const f of found) out.push(`- ${f.statement} [${f.source}]`);
    out.push('');
  }
  const tail = sections(record, null, true).plain;
  const body = out.join('\n').trim();
  return { plain: `${body}\n\n${tail}`.trim(), marked: `${body}\n\n${tail}`.trim() };
}

export function titleOf(markdown: string, fallback: string): string {
  const heading = markdown.split('\n').find((l) => /^#\s+\S/.test(l));
  return heading ? heading.replace(/^#\s+/, '').trim().slice(0, 200) : fallback.slice(0, 200);
}

