import { redactSecretsDeep, redactSecretText } from '@/lib/security/secrets';

/** The two values nearly every command carries, as a person says them. */
function inWords(name: string, value: unknown): string | undefined {
  if (name === 'description' && typeof value === 'string') return `Why: ${value}`;
  if (name === 'timeoutMs' && typeof value === 'number') return `Stops after: ${value >= 60_000 ? `${Number((value / 60_000).toFixed(1))} min` : `${Number((value / 1000).toFixed(1))} s`}`;
  return undefined;
}

/**
 * What a tool call would do, as a person reads it before allowing it: the command as it will run, then everything else it
 * carries, one a line, so nothing is approved unseen. A call without a command is shown as its values. Secrets are left out.
 */
export function requestText(input: Record<string, unknown>): string {
  const { command, ...more } = input;
  if (typeof command !== 'string') return JSON.stringify(redactSecretsDeep(input), null, 2);
  const line = redactSecretText(command);
  const extras = Object.entries(redactSecretsDeep(more) as Record<string, unknown>).map(([name, value]) => inWords(name, value) ?? `${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
  return extras.length ? `${line}\n\n${extras.join('\n')}` : line;
}
