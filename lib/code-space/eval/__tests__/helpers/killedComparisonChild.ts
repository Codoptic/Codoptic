// A comparison process for the SIGKILL test (E1 point 4). It runs the real compare path with a scripted attempt: three runs finish,
// the fourth never returns, so the process is killed in the middle with a copy still on disk. Started with node --import tsx.
import { writeFileSync } from 'node:fs';
import type { EvalCase } from '../../caseStore';

const [stateDir, home, projectRoot, compareId, marker] = process.argv.slice(2) as [string, string, string, string, string];
process.env.CODOPTIC_STATE_DIR = stateDir;
process.env.HOME = home;

// Keeps the process alive while the attempt waits for ever.
const keepAlive = setInterval(() => undefined, 60_000);

async function main(): Promise<void> {
  const { compareCodeSpaceItem } = await import('../../compareItem');
  const { writeJob } = await import('../../jobs');
  const item = 'skill:killed';
  const cases: EvalCase[] = ['a1', 'a2', 'a3'].map((id) => ({ id, item, input: `Question ${id}`, expected: 'Says hi', checks: [{ kind: 'contains', text: 'hi' }], savedAt: 0, expectedFromRun: false }));
  const startedAt = Date.now();
  let calls = 0;
  await writeJob({ compareId, item, state: 'running', runsFinished: 0, runsPlanned: 30, startedAt, updatedAt: startedAt });
  await compareCodeSpaceItem({
    itemId: `code-space:${item}`,
    projectRoot,
    cases,
    baseline: { label: 'Now', text: 'Say hi.' },
    candidate: { label: 'Changed', text: 'Say hi warmly.' },
    runs: 5,
    attempt: async () => {
      calls += 1;
      if (calls > 3) {
        writeFileSync(marker, 'ready', 'utf8');
        await new Promise<never>(() => undefined);
      }
      return { answer: 'hi there' };
    },
    judge: async () => null,
    sleep: async () => undefined,
    onProgress: (runsFinished, runsPlanned) => {
      void writeJob({ compareId, item, state: 'running', runsFinished, runsPlanned, startedAt, updatedAt: Date.now() });
    },
  });
  clearInterval(keepAlive);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
