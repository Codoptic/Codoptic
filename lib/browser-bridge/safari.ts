import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { processShared } from '@/lib/processShared';
import { BrowserError, type BrowserDriver, type TabBrief } from './types';

/**
 * Safari through Apple's own scripting, off until the person turns it on in Settings. The agent works only in windows it
 * opened. Safari gives no real input this way, so clicks and typing are the page's own events.
 */
const windows = processShared('browserBridge.safariWindows', () => new Set<number>());

/** The script gets its values as arguments, never pasted into its text. */
const SCRIPT = `
function run(argv) {
  const [what, id, value] = argv;
  const safari = Application('Safari');
  const windowOf = (n) => { const w = safari.windows.whose({ id: Number(n) })(); if (!w.length) throw new Error('NOWINDOW'); return w[0]; };
  const brief = (w) => { const t = w.currentTab(); return { tabId: w.id(), url: t.url() || '', title: t.name() || '' }; };
  if (what === 'open') {
    if (id) windowOf(id).currentTab().url = value;
    else { const before = safari.windows().map((w) => w.id()); safari.Document({ url: value }).make(); const made = safari.windows().find((w) => !before.includes(w.id())); return JSON.stringify(brief(made)); }
    return JSON.stringify(brief(windowOf(id)));
  }
  if (what === 'brief') return JSON.stringify(brief(windowOf(id)));
  if (what === 'close') { windowOf(id).close(); return '{}'; }
  if (what === 'js') return safari.doJavaScript(value, { in: windowOf(id).currentTab() }) || 'null';
}`;

function script(args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-', ...args], { timeout: 30_000, maxBuffer: 32_000_000, signal }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout.trim());
      if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
      reject(explain(stderr || error.message));
    });
    child.stdin?.end(SCRIPT);
  });
}

export function explain(text: string): BrowserError {
  if (/NOWINDOW/.test(text)) return new BrowserError('noTab', 'That Safari window is closed.');
  if (/-1743|not authori[sz]ed/i.test(text)) return new BrowserError('notAllowed', 'macOS has not allowed Codoptic to control Safari. The person can allow it in System Settings, Privacy & Security, Automation.');
  if (/JavaScript from Apple Events/i.test(text)) return new BrowserError('notAllowed', 'Safari does not allow this yet. The person has to turn on "Allow JavaScript from Apple Events" in Safari Settings, Developer.');
  if (/ETIMEDOUT|timed out|-1712|SIGTERM/i.test(text)) return new BrowserError('timeout', 'Safari did not answer. It may be showing a question that needs the person.');
  return new BrowserError('failed', `Safari could not do that: ${text.trim().slice(0, 200)}`);
}

const pageScript = () => readFileSync(path.join(/* turbopackIgnore: true */ process.cwd(), 'extensions', 'browser', 'page.js'), 'utf8');

async function brief(tabId: number, signal?: AbortSignal): Promise<TabBrief> {
  if (!windows.has(tabId)) throw new BrowserError('noTab', 'Codoptic did not open that Safari window.');
  try {
    return JSON.parse(await script(['brief', String(tabId)], signal)) as TabBrief;
  } catch (error) {
    if ((error as BrowserError).code === 'noTab') windows.delete(tabId);
    throw error;
  }
}

async function inPage(tabId: number, name: string, args: unknown[], signal?: AbortSignal): Promise<Record<string, unknown>> {
  const where = await brief(tabId, signal);
  if (!/^https?:/.test(where.url)) throw new BrowserError('notWeb', 'That window does not show a web page.');
  const call = `${pageScript()}\n;JSON.stringify(globalThis.__codopticPage(${JSON.stringify(name)}, ...${JSON.stringify(args)}))`;
  const answer = JSON.parse(await script(['js', String(tabId), call], signal)) as Record<string, unknown> | null;
  if (!answer) throw new BrowserError('failed', 'The page did not answer. Read it again.');
  return answer;
}

async function settledAddress(tabId: number, signal?: AbortSignal): Promise<TabBrief> {
  for (let tries = 0; tries < 40; tries += 1) {
    const ready = await script(['js', String(tabId), 'document.readyState'], signal).catch((error: BrowserError) => { if (error.code === 'notAllowed') throw error; return ''; });
    if (ready === 'complete') break;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return brief(tabId, signal);
}

export const safariDriver: BrowserDriver = {
  browser: 'safari',
  realInput: false,
  async call<T>(method: string, params: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
    const tabId = Number(params.tabId);
    const answer = async (): Promise<unknown> => {
      switch (method) {
        case 'tabs':
          return (await Promise.all([...windows].map((id) => brief(id, signal).catch(() => null)))).filter(Boolean);
        case 'open': {
          if (params.tabId !== undefined) await brief(tabId, signal);
          const made = JSON.parse(await script(['open', params.tabId === undefined ? '' : String(tabId), String(params.url)], signal)) as TabBrief;
          windows.add(made.tabId);
          await new Promise((resolve) => setTimeout(resolve, 400));
          return settledAddress(made.tabId, signal);
        }
        case 'page': {
          const args = [...(params.ref === undefined ? [] : [params.ref]), ...((params.args as unknown[]) ?? [])];
          const result = await inPage(tabId, String(params.name), args, signal);
          return params.name === 'read' || params.name === 'focused' ? [{ frameId: 0, ...result }] : result;
        }
        case 'after':
          // A window the page closed itself is an answer, not a failure.
          return settledAddress(tabId, signal).catch((error: BrowserError) => { if (error.code === 'noTab') return { closed: true }; throw error; });
        case 'close':
          await brief(tabId, signal);
          await script(['close', String(tabId)], signal);
          windows.delete(tabId);
          return { ok: true };
        case 'shot':
          throw new BrowserError('unsupported', 'Safari cannot give a picture of a page this way. Use read, or open the page in Chrome.');
        default:
          throw new BrowserError('unsupported', `Safari cannot do "${method}".`);
      }
    };
    return (await answer()) as T;
  },
};
