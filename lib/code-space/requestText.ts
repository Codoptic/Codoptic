import { redactSecretsDeep, redactSecretText } from '@/lib/security/secrets';

/**
 * What a tool call would do, as a person reads it before allowing it: the command as it will run, then everything else it
 * carries, one a line, so nothing is approved unseen. A call without a command is shown as its values. Secrets are left out.
 */
export function requestText(input: Record<string, unknown>): string {
  const { command, ...more } = input;
  if (typeof command !== 'string') return JSON.stringify(redactSecretsDeep(input), null, 2);
  const line = redactSecretText(command);
  const extras = Object.entries(redactSecretsDeep(more) as Record<string, unknown>).map(([name, value]) => `${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
  return extras.length ? `${line}\n\nWith it:\n${extras.join('\n')}` : line;
}
