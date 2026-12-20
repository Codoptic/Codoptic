/**
 * Run as its own process by `sharedStateProcesses.test.ts`: it updates one mission and appends to one run's event log,
 * the way a second server sharing the same state folder would. Prints `{ failed }` when done.
 */
import { JsonlEventStore } from '../eventStore';
import { updateMission } from '../missionStore';

const [root, storeDir, id, countRaw, startAtRaw] = process.argv.slice(2);
const count = Number(countRaw);
const startAt = Number(startAtRaw);

async function main(): Promise<void> {
  const store = new JsonlEventStore(storeDir);
  while (Date.now() < startAt) await new Promise((resolve) => setTimeout(resolve, 1));
  let failed = 0;
  for (let i = 0; i < count; i += 1) {
    try {
      await updateMission(root!, id!, (mission) => {
        mission.budget.turnsUsed += 1;
        mission.budget.spendUsd += 0.01;
      });
      await store.emit({ type: 'run.created', runId: id!, payload: { n: i } });
    } catch {
      failed += 1;
    }
  }
  process.stdout.write(JSON.stringify({ failed }));
}

void main();
