/**
 * M11: git reads repository config, so a cloned repo can make `git status` or `git diff` run code
 * through core.fsmonitor, diff.external, a textconv driver or a pager. Every git call Codoptic
 * makes (including model-issued ones) is prefixed with these overrides.
 */
export const HARDENED_GIT_ARGS = [
  '-c', 'core.fsmonitor=false',
  '-c', 'core.pager=cat',
  '-c', 'diff.external=',
  '-c', 'protocol.ext.allow=never',
  '-c', 'core.sshCommand=ssh',
];

export function hardenGitArgs(args: string[]): string[] {
  // Find the subcommand, skipping global options and the values of -C / -c.
  let index = 0;
  while (index < args.length && args[index]!.startsWith('-')) index += args[index] === '-C' || args[index] === '-c' ? 2 : 1;
  const verb = args[index];
  const rest = [...args];
  // External diff drivers and textconv also come from repo config; refuse them for diff-like verbs.
  if (verb && ['diff', 'log', 'show'].includes(verb) && !args.includes('--no-ext-diff')) {
    rest.splice(index + 1, 0, '--no-ext-diff', '--no-textconv');
  }
  return [...HARDENED_GIT_ARGS, ...rest];
}

export const HARDENED_GIT_ENV = { GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
