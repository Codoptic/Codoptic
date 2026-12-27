import type { PageRead, SearchHit } from '../book';
import type { ModelFn, ModelLabel, ResearchDeps } from '../model';

/** Test doubles for the model and the web. No network is used. */

export type Reply = string | ((user: string, signal?: AbortSignal) => string | Promise<string>);

export interface ModelCall {
  label: ModelLabel;
  system: string;
  user: string;
}

export function lane(question: string, query: string): Record<string, unknown> {
  return { question, settles: `${question} is answered`, firstQueries: [query] };
}

const DEFAULTS: Record<ModelLabel, string> = {
  plan: JSON.stringify({ lanes: [lane('Lane one', 'q1'), lane('Lane two', 'q2'), lane('Lane three', 'q3')], outOfScope: ['pricing'] }),
  choose: '{"pick":[1]}',
  notes: '{"findings":[],"nextQueries":[],"done":true}',
  gaps: '{"gaps":[]}',
  write: '# Title\n\n## Result\nNothing was found.',
  judge: '{"verdicts":[]}',
  repair: '{"remove":true,"reason":"no support"}',
  compare: '{"conflicts":[]}',
};

/** Canned replies by step. A reply can be a function of the user message, and may throw. */
export function fakeModel(replies: Partial<Record<ModelLabel, Reply>> = {}): { model: ModelFn; calls: ModelCall[] } {
  const calls: ModelCall[] = [];
  const model: ModelFn = async (label, system, user, signal) => {
    calls.push({ label, system, user });
    const reply = replies[label] ?? DEFAULTS[label];
    return typeof reply === 'function' ? reply(user, signal) : reply;
  };
  return { model, calls };
}

/** Picks every candidate the chooser was shown, up to the caller's limit. */
export const pickAll = (user: string): string => JSON.stringify({ pick: [...user.matchAll(/^\[(\d+)\] /gm)].map((m) => Number(m[1])) });

export function hit(url: string, title = 'Page', date: string | null = '2026-03-02'): SearchHit {
  return { url, title, date, snippet: `${title} snippet` };
}

export interface FakeWebOptions {
  /** Search results by exact query. Unlisted queries return nothing. */
  hits?: Record<string, SearchHit[]>;
  /** Page results by address. An Error value makes the read fail. */
  pages?: Record<string, PageRead | Error>;
  /** Queries whose search fails. */
  failSearch?: string[];
}

/** A fake search and page reader. It records each call, so tests can check what was fetched. */
export function fakeWeb(opts: FakeWebOptions = {}): { deps: Pick<ResearchDeps, 'search' | 'read'>; searched: string[]; read: string[] } {
  const searched: string[] = [];
  const read: string[] = [];
  return {
    searched,
    read,
    deps: {
      search: async (query) => {
        searched.push(query);
        if (opts.failSearch?.includes(query)) throw new Error('The search service is down.');
        return opts.hits?.[query] ?? [];
      },
      read: async (url) => {
        read.push(url);
        const page = opts.pages?.[url];
        if (!page) throw new Error(`No page for ${url}`);
        if (page instanceof Error) throw page;
        return page;
      },
    },
  };
}

export function abortError(): Error {
  const err = new Error('Stopped.');
  err.name = 'AbortError';
  return err;
}
