import { promises as fs } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A loop never pushes, deploys, sends or publishes (brief point 12). These checks read the loop's own source: any git
 * subcommand that reaches a remote, any network client, and any deploy or mail tool fails the test when it is added.
 */
const here = path.resolve(__dirname, '..');
const sources = async () => {
  const names = (await fs.readdir(here)).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'));
  return Promise.all(names.map(async (name) => ({ name, text: await fs.readFile(path.join(here, name), 'utf8') })));
};

const REMOTE_GIT = ['push', 'fetch', 'pull', 'remote', 'clone', 'send-pack', 'ls-remote', 'request-pull', 'publish'];

describe('the improve loop never reaches outside the machine', () => {
  it('runs no git subcommand that reaches a remote', async () => {
    for (const { name, text } of await sources()) {
      const subcommands = [...text.matchAll(/git\(\s*[^,]+,\s*\[\s*(?:\.\.\.IDENTITY,\s*)?'([a-z-]+)'/g)].map((m) => m[1]!);
      const execArgs = [...text.matchAll(/run\('git',\s*\[\s*(?:[^\]]*?)'([a-z-]+)'/g)].map((m) => m[1]!);
      for (const sub of [...subcommands, ...execArgs]) expect(REMOTE_GIT, `${name} runs git ${sub}`).not.toContain(sub);
    }
  });

  it('uses no network client, deploy tool, mail or publishing call', async () => {
    const banned = [/\bfetch\s*\(/, /\bhttps?\.request\b/, /\bnet\.connect\b/, /\bsendMail\b/, /\bvercel\b/i, /\bgh\s+(pr|api|release)\b/, /\bnpm\s+publish\b/, /\bdeploy\w*\s*\(/i, /\boutlook_send|teams_send|clickup_send/];
    for (const { name, text } of await sources()) {
      for (const pattern of banned) expect(pattern.test(text), `${name} matches ${pattern}`).toBe(false);
    }
  });
});
