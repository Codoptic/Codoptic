import type { ResearchDeps } from './model';
import { CHOOSE_SYSTEM, NOTES_SYSTEM } from './prompts';
import type { SourceBook } from './book';
import type { Lane, LaneOrigin, ResearchRecord, ResearchSource } from './types';
import { describeError, isAbort, parseJsonObject, quoteInText, untrusted } from './text';

/** What a lane needs from its run. Lanes never throw except to say the run was stopped. */
export interface RunCtx {
  record: ResearchRecord;
  book: SourceBook;
  deps: ResearchDeps;
  signal?: AbortSignal;
  emit: (message: string) => void;
  save: () => Promise<void>;
  /** Safety bound on rounds in one lane. A lane usually stops earlier, when two rounds add nothing. */
  maxRounds: number;
  /** False when the person named only local folders: no web search or page read happens. */
  web: boolean;
}

/** Candidate sources offered to the chooser in one round. Bounded so a large local folder cannot flood the prompt. */
const MAX_CANDIDATES = 40;
const MAX_PICKS = 3;

export function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const err = new Error('Stopped.');
  err.name = 'AbortError';
  throw err;
}

export function newLane(record: ResearchRecord, question: string, settles: string, firstQueries: string[], origin: LaneOrigin, at = 0): Lane {
  return {
    // `at` is its place among lanes made together, before any of them is in the record.
    id: `L${record.lanes.length + at + 1}`,
    question: question.trim().slice(0, 400),
    settles: settles.trim().slice(0, 400),
    firstQueries: firstQueries.map((q) => q.trim()).filter((q) => q.length > 0 && q.length <= 300).slice(0, 3),
    origin,
    state: 'queued',
    pagesRead: 0,
    rounds: 0,
  };
}

/**
 * One lane: search, choose pages, read them, note findings, and decide whether another round is needed. Stops when a
 * round's answer is complete, or when two rounds in a row add nothing new.
 */
export async function runLane(lane: Lane, ctx: RunCtx): Promise<void> {
  lane.state = 'running';
  ctx.emit(`Lane ${lane.id} started: ${short(lane.question)}`);
  await ctx.save();
  const used = new Set<number>();
  let queries = lane.firstQueries;
  let stale = 0;
  try {
    // A round with no query still runs over the stored sources, so local documents are used without any web search.
    for (let round = 1; round <= ctx.maxRounds; round++) {
      if (round > 1 && queries.length === 0) break;
      throwIfAborted(ctx.signal);
      lane.rounds = round;
      const hits = await searchAll(lane, queries, ctx);
      if (round === 1 && queries.length && !hits.length) lane.note = 'The searches found no pages.';
      const candidates = candidatesFor(hits, ctx.book, used);
      const picked = await choose(lane, candidates, ctx);
      const pages: ResearchSource[] = [];
      for (const source of picked) used.add(source.n);
      for (const read of await Promise.all(picked.map((source) => ctx.book.ensureRead(source, ctx.deps.read, lane.id, ctx.signal)))) if (read.status === 'read') pages.push(read);
      const notes = pages.length ? await notesOnPages(lane, pages, ctx) : { findings: [], nextQueries: [], done: false };
      let added = 0;
      for (const f of notes.findings) {
        if (ctx.record.findings.some((x) => x.statement === f.statement && x.source === f.source)) continue;
        ctx.record.findings.push({ id: `F${ctx.record.findings.length + 1}`, lane: lane.id, statement: f.statement, quote: f.quote, source: f.source });
        added++;
      }
      lane.pagesRead += pages.length;
      ctx.emit(`Lane ${lane.id}: ${pages.length} page${pages.length === 1 ? '' : 's'} read, ${added} new finding${added === 1 ? '' : 's'}`);
      await ctx.save();
      stale = pages.length && added ? 0 : stale + 1;
      if (notes.done || stale >= 2) break;
      queries = notes.nextQueries;
    }
    lane.state = 'done';
  } catch (err) {
    if (isAbort(err)) {
      lane.state = 'stopped';
      lane.note = 'Stopped before it finished.';
    } else {
      // One lane failing is reported on the lane; the other lanes and the report go on.
      lane.state = 'failed';
      lane.note = describeError(err);
      ctx.emit(`Lane ${lane.id} failed: ${short(lane.note)}`);
    }
  }
  await ctx.save();
}

/** Runs the search for each query. Fails only when every query fails. */
async function searchAll(lane: Lane, queries: string[], ctx: RunCtx): Promise<ResearchSource[]> {
  if (!ctx.web || !queries.length) return [];
  const found: ResearchSource[] = [];
  const failures: string[] = [];
  const answers = await Promise.allSettled(queries.map((query) => ctx.deps.search(query, ctx.signal)));
  throwIfAborted(ctx.signal);
  answers.forEach((answer, i) => {
    if (answer.status === 'fulfilled') {
      for (const hit of answer.value) {
        const source = ctx.book.register(hit, lane.id);
        if (source) found.push(source);
      }
    }
    else if (isAbort(answer.reason)) throw answer.reason;
    else failures.push(`"${short(queries[i]!, 60)}": ${describeError(answer.reason)}`);
  });
  if (failures.length === queries.length) throw new Error(`No search answered. ${failures.join(' ')}`);
  return found;
}

/** Hits from this round first, then read sources this lane has not used, each once. */
function candidatesFor(hits: ResearchSource[], book: SourceBook, used: Set<number>): ResearchSource[] {
  const out = new Map<number, ResearchSource>();
  for (const s of hits) if (!used.has(s.n)) out.set(s.n, s);
  for (const s of book.sources) if (s.status === 'read' && !used.has(s.n) && !out.has(s.n)) out.set(s.n, s);
  return [...out.values()].slice(0, MAX_CANDIDATES);
}

async function choose(lane: Lane, candidates: ResearchSource[], ctx: RunCtx): Promise<ResearchSource[]> {
  if (!candidates.length) return [];
  const list = candidates.map((s) => `[${s.n}] ${s.title} | ${s.address} | ${s.date ?? 'no date'} | ${(s.snippet ?? s.passages.slice(0, 300)).replace(/\s+/g, ' ')}`);
  const user = `Lane question: ${lane.question}\nSettled when: ${lane.settles}\n\nSources:\n${untrusted(list.join('\n'))}`;
  const reply = await ctx.deps.model('choose', CHOOSE_SYSTEM, user, ctx.signal);
  const parsed = parseJsonObject(reply);
  const wanted = Array.isArray(parsed?.pick) ? parsed.pick : [];
  const byNumber = new Map(candidates.map((s) => [s.n, s]));
  const picks: ResearchSource[] = [];
  for (const value of wanted) {
    const source = byNumber.get(Number(value));
    if (source && !picks.includes(source)) picks.push(source);
    if (picks.length === MAX_PICKS) break;
  }
  // A reply the code cannot read still lets the lane go on, with the first candidates.
  return parsed ? picks : candidates.slice(0, 2);
}

interface Note {
  statement: string;
  quote: string;
  source: number;
}

/** One call per page, side by side: a short answer about one page comes back far sooner than a long one about three. */
async function notesOnPages(lane: Lane, pages: ResearchSource[], ctx: RunCtx): Promise<{ findings: Note[]; nextQueries: string[]; done: boolean }> {
  const answers = await Promise.allSettled(pages.map((page) => takeNotes(lane, [page], ctx)));
  throwIfAborted(ctx.signal);
  const read = answers.flatMap((answer) => (answer.status === 'fulfilled' ? [answer.value] : []));
  if (!read.length) throw (answers[0] as PromiseRejectedResult).reason;
  const rejected = read.reduce((sum, item) => sum + item.rejected, 0);
  if (rejected) lane.note = `${rejected} quote${rejected === 1 ? '' : 's'} not found in the page ${rejected === 1 ? 'was' : 'were'} dropped.`;
  return {
    findings: read.flatMap((item) => item.findings),
    // Every page's first idea before any page's second.
    nextQueries: [0, 1, 2].flatMap((i) => read.flatMap((item) => item.nextQueries[i] ?? [])).filter((query, i, all) => all.indexOf(query) === i).slice(0, 3),
    done: read.some((item) => item.done),
  };
}

async function takeNotes(lane: Lane, pages: ResearchSource[], ctx: RunCtx): Promise<{ findings: Note[]; nextQueries: string[]; done: boolean; rejected: number }> {
  const blocks = pages.map((p) => `Source [${p.n}] ${p.title} (${p.date ?? 'no date'})\n${untrusted(p.passages)}`);
  const user = `Lane question: ${lane.question}\nSettled when: ${lane.settles}\n\n${blocks.join('\n\n')}`;
  const reply = await ctx.deps.model('notes', NOTES_SYSTEM, user, ctx.signal);
  const parsed = parseJsonObject(reply);
  const byNumber = new Map(pages.map((p) => [p.n, p]));
  const findings: Note[] = [];
  let rejected = 0;
  for (const item of Array.isArray(parsed?.findings) ? parsed.findings : []) {
    const f = item as Record<string, unknown>;
    const source = byNumber.get(Number(f.source));
    const statement = typeof f.statement === 'string' ? f.statement.trim() : '';
    const quote = typeof f.quote === 'string' ? f.quote : '';
    // A quote the page does not contain is dropped here, so the writer never sees an invented one.
    if (!source || !statement || !quoteInText(quote, source.passages)) {
      rejected++;
      continue;
    }
    findings.push({ statement: statement.slice(0, 600), quote: quote.slice(0, 600), source: source.n });
  }
  const nextQueries = Array.isArray(parsed?.nextQueries) ? parsed.nextQueries.filter((q): q is string => typeof q === 'string' && q.trim().length > 0).slice(0, 3) : [];
  return { findings, nextQueries, done: parsed?.done === true, rejected };
}

function short(text: string, max = 90): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

