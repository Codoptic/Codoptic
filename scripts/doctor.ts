/**
 * Codoptic health check from the terminal.
 *
 *   npm run doctor            # prints each check, what was found, and the fix
 *   npm run doctor -- --json  # the same report as JSON
 *
 * Exits 1 when any check failed, so it can gate a script. Warnings exit 0. Reads .env and .env.local the way the
 * app does. Makes real one-token requests to each model provider that has a key set.
 */
import { codopticEnv } from '@/lib/agent/providers/keyPool';
import { runHealthChecks, type HealthResult, type HealthStatus } from '@/lib/health';

const MARK: Record<HealthStatus, string> = { ok: 'ok     ', warning: 'warning', failed: 'FAILED ' };

function printText(results: HealthResult[], overall: HealthStatus): void {
  for (const result of results) {
    console.log(`[${MARK[result.status]}] ${result.name}`);
    console.log(`           ${result.found}`);
    if (result.fix) console.log(`           Fix: ${result.fix}`);
  }
  const summary = overall === 'ok' ? 'All checks passed.' : overall === 'warning' ? 'Passed with warnings.' : 'Some checks failed.';
  console.log(`\n${summary}`);
}

async function main(): Promise<number> {
  // Command-line scripts do not load .env files as Next does. Real environment values still win.
  for (const [key, value] of Object.entries(codopticEnv())) {
    if (value !== undefined && process.env[key] === undefined) process.env[key] = value;
  }
  const report = await runHealthChecks();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printText(report.results, report.overall);
  }
  return report.overall === 'failed' ? 1 : 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : 'The health checks could not run.');
    process.exitCode = 1;
  },
);
