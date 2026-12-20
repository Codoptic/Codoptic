/**
 * Run as its own process by `trustStoreProcesses.test.ts`: it records hook trust for `count` made-up folders, the way a second
 * server sharing the same `~/.codoptic/trust.json` would. Prints `{ failed }` when done.
 */
import { grantHookTrust } from '../workspaceTrust';

const [prefix, countRaw, startAtRaw] = process.argv.slice(2);
const count = Number(countRaw);
const startAt = Number(startAtRaw);

async function main(): Promise<void> {
  while (Date.now() < startAt) await new Promise((resolve) => setTimeout(resolve, 1));
  let failed = 0;
  for (let i = 0; i < count; i += 1) {
    try {
      await grantHookTrust(`${prefix}-${i}`, `digest-${i}`);
    } catch {
      failed += 1;
    }
  }
  process.stdout.write(JSON.stringify({ failed }));
}

void main();
