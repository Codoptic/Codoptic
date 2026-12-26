import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { bridgeDir } from './paths';

/**
 * Sign-ins the person saved for the agent to use. The password is in the Mac's Keychain; this file holds only the site and
 * the user name. A password is looked up for one exact site, typed there, and never given to a model, an event or a log.
 */
export interface Login { id: string; site: string; user: string }
const SERVICE = 'Codoptic sign-in';
const file = () => path.join(bridgeDir(), 'logins.json');

/** Tests put their own in place of the Keychain. */
export const keychain = {
  run: (args: string[], input?: string) => new Promise<string>((resolve, reject) => {
    const child = execFile('/usr/bin/security', args, { timeout: 60_000 }, (error, stdout) => (error ? reject(new Error('The Keychain did not allow it.')) : resolve(stdout)));
    child.stdin?.end(input ?? '');
  }),
};

export function listLogins(): Login[] {
  try {
    const rows = JSON.parse(readFileSync(file(), 'utf8')) as Login[];
    return Array.isArray(rows) ? rows.filter((row) => row.id && row.site && typeof row.user === 'string') : [];
  } catch {
    return [];
  }
}
function save(rows: Login[]): void {
  mkdirSync(bridgeDir(), { recursive: true, mode: 0o700 });
  const temp = `${file()}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(rows), { mode: 0o600 });
  renameSync(temp, file());
}

/** Exactly this address: a password for one site is never offered to another, whatever it calls itself. */
export function siteFor(address: string): string | null {
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(address) ? address : `https://${address}`);
    const local = /^(localhost|127\.0\.0\.1|\[::1\]|.*\.localhost)$/.test(url.hostname);
    return url.protocol === 'https:' || (url.protocol === 'http:' && local) ? url.origin : null;
  } catch {
    return null;
  }
}

export async function addLogin(address: string, user: string, password: string): Promise<Login> {
  const site = siteFor(address);
  if (!site) throw new Error('Use an https address, such as https://example.com.');
  const rows = listLogins();
  const known = rows.find((row) => row.site === site && row.user === user);
  const login = known ?? { id: randomBytes(9).toString('hex'), site, user };
  // Through standard input, because a command's arguments can be read by every program on the Mac.
  await keychain.run(['-i'], `add-generic-password -U -s "${SERVICE}" -a ${login.id} -w ${Buffer.from(password, 'utf8').toString('base64url')}\n`);
  // In that mode a refusal is not an error, so it is read back.
  if ((await passwordOf(login)) !== password) throw new Error('The Keychain did not keep it.');
  if (!known) save([...rows, login]);
  return login;
}

export async function removeLogin(id: string): Promise<void> {
  const rows = listLogins();
  if (!rows.some((row) => row.id === id)) return;
  await keychain.run(['delete-generic-password', '-s', SERVICE, '-a', id]).catch(() => undefined);
  save(rows.filter((row) => row.id !== id));
}

export const loginsFor = (url: string): Login[] => {
  const site = siteFor(url);
  return site ? listLogins().filter((row) => row.site === site) : [];
};
export const passwordOf = async (login: Login): Promise<string> => Buffer.from((await keychain.run(['find-generic-password', '-s', SERVICE, '-a', login.id, '-w'])).trim(), 'base64url').toString('utf8');
