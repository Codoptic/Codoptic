import path from 'node:path';
import { getCodeSpaceStore } from '@/lib/code-space/runtime/serverStore';
import { sandboxStatus } from '@/lib/code-space/runtime/sandboxRuntime';
import { redactSecretText } from '@/lib/security/secrets';
import { checkEmailSignIn, checkNtfy } from './alerts';
import { checkProviders, defaultProviderDeps } from './providers';
import { checkDisk, checkGit, checkNodeVersion, checkSandbox, checkStorage, statfsFreeBytes } from './system';
import { buildReport, withoutAddresses, type HealthReport, type HealthResult } from './types';

export * from './types';
export { checkEmailSignIn, checkNtfy } from './alerts';
export { checkProviders, classifyProviderError, defaultProviderDeps, probeProvider } from './providers';
export { checkDisk, checkGit, checkNodeVersion, checkSandbox, checkStorage, nodeSupportsSqlite } from './system';

type Check = () => HealthResult | HealthResult[] | Promise<HealthResult | HealthResult[]>;

/**
 * Runs every check. A check that throws becomes a failed result, so one broken check never hides the others.
 * Nothing in the report carries a key, a password, a token or an address.
 */
export async function runHealthChecks(
  env: Record<string, string | undefined> = process.env,
  options: { models?: boolean } = {},
): Promise<HealthReport> {
  const models = options.models !== false;
  const store = getCodeSpaceStore();
  const storeFolder = path.dirname(store.databasePath);
  const checks: Check[] = [
    () => checkNodeVersion(),
    () =>
      checkStorage({
        readStore: () => store.read(),
        status: () => store.status(),
        folder: storeFolder,
      }),
    () => checkGit(),
    () => checkSandbox(sandboxStatus(env)),
    () => checkDisk({ freeBytes: statfsFreeBytes, folder: storeFolder }),
    () => (models ? checkProviders(defaultProviderDeps(env)) : [skippedModels()]),
    () => checkEmailSignIn(),
    () => checkNtfy(),
  ];
  const settled = await Promise.all(
    checks.map(async (run, index) => {
      try {
        return await run();
      } catch (error) {
        return [{ id: `check-${index}`, name: 'Check could not run', status: 'failed' as const, found: error instanceof Error ? error.message : String(error), fix: 'Restart Codoptic and run the check again.' }];
      }
    }),
  );
  const results = settled.flat().map((result) => scrub(result, env));
  return buildReport(results);
}

/** Said in place of the provider checks when --no-models leaves out their one-token requests. It is a warning, so a script sees it. */
function skippedModels(): HealthResult {
  return {
    id: 'providers',
    name: 'Model providers',
    status: 'warning',
    found: 'The model checks were left out (--no-models), so no provider was asked for an answer.',
    fix: 'Run the check again without --no-models to send one short request to each provider that has a key.',
  };
}

function scrub(result: HealthResult, env: Record<string, string | undefined>): HealthResult {
  const clean = (text: string) => withoutAddresses(redactSecretText(text, env as NodeJS.ProcessEnv));
  return { ...result, found: clean(result.found), fix: result.fix === null ? null : clean(result.fix) };
}
