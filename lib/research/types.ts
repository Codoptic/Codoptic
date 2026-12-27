/** Records kept by the deep research engine. A report is one JSON file, and it holds the sources it was written from. */

export type SourceKind = 'web' | 'local';
/** read: passages are stored. not_read: found by search, not fetched. unreadable: fetch or file read failed. */
export type SourceStatus = 'read' | 'not_read' | 'unreadable';

export interface ResearchSource {
  /** Number shown as [n] in the report. Stable across a follow-up. */
  n: number;
  kind: SourceKind;
  title: string;
  /** The web address, or the project-relative path of a local file. */
  address: string;
  /** Publication date (web) or last change (local), YYYY-MM-DD, or null when unknown. */
  date: string | null;
  status: SourceStatus;
  /** The stored page text. Untrusted: it is shown and quoted, never followed. */
  passages: string;
  /** The search snippet, kept until the page is read. */
  snippet?: string;
  error?: string;
  /** The page was longer than the stored limit: only its start is kept, and the report says so. */
  truncated?: boolean;
  /** Lanes that found or read this source. */
  lanes: string[];
}

export type LaneOrigin = 'plan' | 'gap' | 'question';
export type LaneState = 'queued' | 'running' | 'done' | 'failed' | 'stopped';

export interface Lane {
  id: string;
  question: string;
  settles: string;
  firstQueries: string[];
  origin: LaneOrigin;
  state: LaneState;
  pagesRead: number;
  rounds: number;
  note?: string;
}

export interface Finding {
  /** F1, F2 ... Used as [F1] inside the writer's text, then rendered as [n]. */
  id: string;
  lane: string;
  statement: string;
  /** The exact words from the source passage. Checked by code before a finding is kept. */
  quote: string;
  /** Source number. */
  source: number;
}

export type ClaimStatus = 'supported' | 'partly' | 'repaired' | 'not_supported' | 'contradicted' | 'unchecked';

export interface Claim {
  id: string;
  /** The sentence as it reads in the report, with [n] citations. */
  text: string;
  citations: number[];
  findings: string[];
  status: ClaimStatus;
  /** True when the sentence is in the report body. Removed claims are listed under "Could not confirm" or "Sources disagree". */
  inBody: boolean;
  note?: string;
}

export interface CheckCounts {
  checked: number;
  supported: number;
  partly: number;
  repaired: number;
  notSupported: number;
  contradicted: number;
  removed: number;
  uncited: number;
}

/** One side of a disagreement: a stored finding, with the quote the code checked against its page. */
export interface ConflictSide {
  finding: string;
  source: number;
  statement: string;
  quote: string;
}

/** Two findings from different sources that answer the same question differently. follow is the finding the report's own text rests on, or null when it uses both or neither. */
export interface Conflict {
  id: string;
  question: string;
  sides: [ConflictSide, ConflictSide];
  follow: string | null;
  why: string;
}

export type ReportStatus = 'running' | 'complete' | 'partial' | 'failed';
/** plan_ready: the parts are listed and wait for the person, who can change them before any page is read. */
export type ReportStage = 'planning' | 'plan_ready' | 'researching' | 'gaps' | 'writing' | 'checking' | 'done';

export interface ResearchRecord {
  id: string;
  question: string;
  title: string;
  status: ReportStatus;
  stage: ReportStage;
  /** Set when the run stopped early, or failed. */
  error?: string;
  stopped: boolean;
  /** The record this follow-up was made from. */
  parentId?: string;
  createdAt: number;
  updatedAt: number;
  /** The process that is running it. A record whose process has gone is shown as partial. */
  pid: number;
  /** What the report may read, so a carried-on report reads no more than the first time. No value: the web. */
  web?: boolean;
  folders?: string[];
  /** The model it ran on, never its key. A report carried on after a restart uses the same one. */
  ranOn?: { providerId: string; model: string };
  /** Started by an agent's run. That run asks for it again after a restart, so the server does not. */
  byAgent?: boolean;
  /** How often the server carried it on by itself. */
  restarts?: number;
  outOfScope: string[];
  lanes: Lane[];
  sources: ResearchSource[];
  findings: Finding[];
  claims: Claim[];
  /** Disagreements between sources. Optional so reports saved before this existed still load. */
  conflicts?: Conflict[];
  check: CheckCounts | null;
  /** The report as Markdown: [n] citations, a Sources list, and sections for what was not confirmed. */
  markdown: string;
  /** The same report with {{claim:cN}} tokens where the UI shows each claim's status. */
  markedMarkdown: string;
  timings: Record<string, number>;
}

export interface ResearchSummary {
  id: string;
  question: string;
  title: string;
  status: ReportStatus;
  stage: ReportStage;
  createdAt: number;
  updatedAt: number;
  sourceCount: number;
  claimCount: number;
  parentId?: string;
}
