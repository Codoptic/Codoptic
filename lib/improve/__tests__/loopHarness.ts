// Test harness for the improve loop: disk-backed folders and commits, real measure processes, and a scripted stand-in agent.
// No git here: a commit is a snapshot folder. The git adapter is tested on its own (gitPorts.test.ts).
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { freezeMeasure, type FrozenManifest } from '../frozen';
import { runMeasure, type MeasureRun } from '../measure';
import type { AgentContext, LoopPorts } from '../loop';
import type { LoopSettings, LoopState } from '../state';

export const COMMAND = 'node scripts/bench.mjs';

/** A measure that reads DELAY from src/speed.ts. DELAY 999 hangs and announces its pid (a measure that takes too long). DELAY NaN fails. */
export const BENCH = `import { readFileSync, writeFileSync } from 'node:fs';
const src = readFileSync('src/speed.ts', 'utf8');
const delay = Number(/DELAY = (\\d+)/.exec(src)?.[1]);
if (delay === 999) { writeFileSync('started.marker', String(process.pid)); setInterval(() => {}, 1000); }
else if (!Number.isFinite(delay)) { throw new Error('no DELAY in src/speed.ts'); }
else console.log('time: ' + delay + ' ms');
`;

export async function makeProject(base: string, delay = 200): Promise<string> {
  const project = path.join(base, 'project');
  await fs.mkdir(path.join(project, 'src'), { recursive: true });
  await fs.mkdir(path.join(project, 'scripts'), { recursive: true });
  await fs.writeFile(path.join(project, 'src', 'speed.ts'), `export const DELAY = ${delay};\n`);
  await fs.writeFile(path.join(project, 'scripts', 'bench.mjs'), BENCH);
  return project;
}

/** A relative-path → content map of a folder, for "the project was never written" checks. */
export async function tree(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (current: string) => {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else out[path.relative(dir, full).split(path.sep).join('/')] = await fs.readFile(full, 'utf8');
    }
  };
  await walk(dir);
  return out;
}

async function listFiles(dir: string): Promise<string[]> {
  return Object.keys(await tree(dir));
}

async function copyTree(from: string, to: string): Promise<void> {
  await fs.rm(to, { recursive: true, force: true });
  await fs.cp(from, to, { recursive: true });
}

export interface Harness {
  base: string;
  project: string;
  stateFolder: string;
  ports: LoopPorts & { branches: Map<string, string>; commitDir(id: string): string };
  state: LoopState;
  saves: LoopState[];
  manifest: FrozenManifest;
  persist: (s: LoopState) => Promise<void>;
}

export interface HarnessOptions {
  base: string;
  delay?: number;
  settings?: Partial<LoopSettings>;
  agent: (folder: string, context: AgentContext) => Promise<{ idea: string }>;
  checks?: (folder: string) => Promise<{ ok: boolean; detail: string; outage?: boolean }>;
  judge?: LoopPorts['judge'];
  /** Optional wrapper around the real measure, for tests that need to act while a measure runs. */
  measure?: (folder: string, options: { signal: AbortSignal; sandbox: { protectProject: boolean } }) => Promise<MeasureRun>;
}

export async function buildHarness(options: HarnessOptions): Promise<Harness> {
  const project = await makeProject(options.base, options.delay ?? 200);
  const stateFolder = path.join(options.base, 'state', 'frozen');
  const folders = path.join(options.base, 'folders');
  const commits = path.join(options.base, 'commits');
  await fs.mkdir(folders, { recursive: true });
  await fs.mkdir(commits, { recursive: true });
  await copyTree(project, path.join(commits, 'c0'));
  const manifest = await freezeMeasure({
    folder: stateFolder,
    projectRoot: project,
    command: COMMAND,
    specs: [{ kind: 'file', rel: 'scripts/bench.mjs' }],
  });
  const folderBase = new Map<string, string>();
  const branches = new Map<string, string>();
  let counter = 0;
  const commitDir = (id: string) => path.join(commits, id);
  const pathOf = (name: string) => path.join(folders, name);
  const settings: LoopSettings = {
    id: 'bench',
    projectRoot: project,
    command: COMMAND,
    rule: { kind: 'line', pattern: 'time: (\\d+) ms' },
    direction: 'lower',
    runsPerMeasure: 3,
    maxRuns: 3,
    noGainRounds: 8,
    timeLimitMs: 60 * 60 * 1000,
    measureTimeoutMs: 20_000,
    ...options.settings,
  };
  const state: LoopState = {
    version: 1,
    settings,
    status: 'ready',
    note: '',
    start: null,
    best: null,
    frozen: manifest,
    rounds: [],
    ruledOut: [],
    running: null,
    usedMs: 0,
    owner: null,
    createdAt: 1,
    updatedAt: 1,
  };
  const saves: LoopState[] = [];
  const persist = async (s: LoopState) => {
    saves.push(JSON.parse(JSON.stringify(s)));
  };
  const ports: Harness['ports'] = {
    branches,
    commitDir,
    pathOf,
    now: () => Date.now(),
    head: async () => 'c0',
    makeFolder: async (name, commit) => {
      await copyTree(commitDir(commit), pathOf(name));
      folderBase.set(name, commit);
    },
    removeFolder: async (name) => {
      await fs.rm(pathOf(name), { recursive: true, force: true });
      folderBase.delete(name);
    },
    moveFolder: async (name, commit) => {
      await copyTree(commitDir(commit), pathOf(name));
      folderBase.set(name, commit);
    },
    changedFiles: async (folder, fromCommit) => {
      const before = await tree(commitDir(fromCommit));
      const after = await tree(folder);
      const names = new Set([...Object.keys(before), ...Object.keys(after)]);
      return [...names].filter((n) => before[n] !== after[n]).sort();
    },
    diffText: async (folder, fromCommit) => {
      const before = await tree(commitDir(fromCommit));
      const after = await tree(folder);
      return Object.keys(after).filter((n) => before[n] !== after[n]).map((n) => `--- ${n}\n${after[n]}`).join('\n');
    },
    commitFolder: async (folder) => {
      const name = path.basename(folder);
      const base = folderBase.get(name) ?? 'c0';
      const changed = await listFiles(folder).then(async () => {
        const before = await tree(commitDir(base));
        const after = await tree(folder);
        return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((n) => before[n] !== after[n]);
      });
      if (changed.length === 0) return null;
      counter += 1;
      const id = `c${counter}`;
      await copyTree(folder, commitDir(id));
      return id;
    },
    nameBranch: async (branch, commit) => {
      branches.set(branch, commit);
    },
    runChecks: async (folder) => (options.checks ? options.checks(folder) : { ok: true, detail: 'no checks set' }),
    agent: options.agent,
    measure: async (folder, opts) =>
      options.measure
        ? options.measure(folder, opts)
        : runMeasure({ command: COMMAND, cwd: folder, rule: settings.rule, timeoutMs: settings.measureTimeoutMs, signal: opts.signal }),
    judge: options.judge,
  };
  return { base: options.base, project, stateFolder, ports, state, saves, manifest, persist };
}
