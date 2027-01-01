import type { AppAsk, CatalogueApp } from './types';

/**
 * What the person fills in for an app that has asks (a folder, or their own address). Each value is checked in words before the app
 * starts. An address is filled only when the result is https, and its host is exactly the host the person typed: a value cannot
 * carry a path, a user name, a port, a query, a fragment or a second host. A folder is an absolute path with no `..` part.
 */
export type FillOutcome = { ok: true; url?: string; command?: { program: string; args: string[] } } | { ok: false; says: string };

const HOST_LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const HOST = new RegExp(`^${HOST_LABEL}(?:\\.${HOST_LABEL})+$`, 'i');
const TEXT = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,79}$/;
const PLACEHOLDER = /\{([A-Za-z]+)\}/g;

function checkOne(ask: AppAsk, raw: string | undefined): { value: string } | { says: string } {
  const value = (raw ?? '').trim();
  if (!value) return { says: `Type ${ask.label.toLowerCase()} first.` };
  if (ask.kind === 'folder') {
    if (!value.startsWith('/') || value.includes('\0') || value.split('/').includes('..') || value.length > 1024) {
      return { says: 'Type the full folder path, starting with /, with no ".." in it.' };
    }
    return { value };
  }
  if (ask.kind === 'host') {
    if (!HOST.test(value) || value.length > 253) {
      return { says: `Type ${ask.label.toLowerCase()} as an address only, such as ${ask.example}: no https://, spaces, slashes, ports or other marks.` };
    }
    return { value: value.toLowerCase() };
  }
  if (!TEXT.test(value) || value.includes('..')) return { says: `Type ${ask.label.toLowerCase()} with letters, digits, dots, dashes or underscores only.` };
  return { value };
}

/** Fills the asks of one app, or says in words what to type. Pure: nothing is started or saved here. */
export function fillAsks(app: CatalogueApp, values: Record<string, string> | undefined): FillOutcome {
  const asks = app.asks ?? [];
  const filled: Record<string, string> = {};
  for (const ask of asks) {
    const checked = checkOne(ask, values?.[ask.key]);
    if ('says' in checked) return { ok: false, says: checked.says };
    filled[ask.key] = checked.value;
  }
  const fill = (text: string): string => text.replace(PLACEHOLDER, (whole, key: string) => filled[key] ?? whole);
  if (app.url) {
    const url = fill(app.url);
    if (/[{}<>]/.test(url)) return { ok: false, says: 'The address still has a part to fill in.' };
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { ok: false, says: 'That is not a valid address.' };
    }
    const hostAsk = asks.find((ask) => ask.kind === 'host');
    const expected = hostAsk ? filled[hostAsk.key] : parsed.hostname;
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port || parsed.hash || parsed.search || parsed.hostname !== expected) {
      return { ok: false, says: 'The address must be https, at the one address you typed.' };
    }
    return { ok: true, url: parsed.toString() };
  }
  if (app.command) {
    const args = app.command.args.map((arg) => fill(arg));
    if (args.some((arg) => /[{}]/.test(arg))) return { ok: false, says: 'The program still has a part to fill in.' };
    return { ok: true, command: { program: app.command.program, args } };
  }
  return { ok: true };
}
