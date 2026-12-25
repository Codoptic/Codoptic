/**
 * The person's own Safari through Apple's scripting, on harmless pages served from this Mac. Needs Safari connected in
 * Codoptic's Settings. Usage: tsx scripts/live/safari-probe.ts. It works in windows it opens itself, and closes them.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';

const PAGES: Record<string, string> = {
  '/form': `<title>Sign up</title><h1>Join us</h1><form onsubmit="event.preventDefault();o.textContent='Hello '+n.value+', '+c.value"><label>Name <input id="n"></label><label>Password <input type="password" value="hunter2"></label><select id="c" aria-label="Country"><option>Norway<option>Canada</select><button>Join now</button></form><a href="/other">More</a><p id="o"></p>`,
  '/search': `<title>Search</title><form role="search" onsubmit="event.preventDefault();o.textContent='found '+q.value"><input id="q" aria-label="Find"></form><p id="o"></p>`,
};

async function main(): Promise<void> {
  const { userBrowser } = await import('@/lib/code-space/runtime/tools/userBrowserTool');
  const { allowSite } = await import('@/lib/browser-bridge/session');
  const site = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><meta charset=utf-8>${PAGES[req.url ?? ''] ?? '<title>Other</title>Other page'}`);
  });
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  const asked: string[] = [];
  const host = { decide: () => ({ permission: 'auto' }), parkApproval: async (call: { input: { command: string } }) => { asked.push(call.input.command); return null; } };
  const ctx = { root: os.tmpdir(), runId: 'safari-probe', autonomy: 'full_access_local', artifacts: new Map(), emitRuntime: async () => undefined, imageInput: true };
  const say = async (input: Record<string, unknown>) => (await userBrowser(host as never, { id: 'c', name: 'user_browser', input: { browser: 'safari', ...input } } as never, ctx as never)).content;
  const ref = (text: string, name: string) => new RegExp(`\\[(\\w+)\\] [\\w ]+ "${name}`).exec(text)?.[1] ?? `no-${name}`;
  let failed = 0;
  const check = (name: string, ok: boolean, detail = '') => {
    if (!ok) failed += 1;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     ${detail.slice(0, 700)}`}`);
  };
  let tab = 0;
  try {
    let page = await say({ action: 'open', url: 'https://example.com' });
    tab = Number(/Tab (\d+)/.exec(page)?.[1]);
    check('opens and reads a public page', page.includes('Example Domain') && tab > 0, page);
    page = await say({ action: 'open', tab, url: `${base}/form` });
    check('reads a form without its password', page.includes('"Name"') && !page.includes('hunter2'), page);
    check('refuses a password', (await say({ action: 'type', tab, ref: ref(page, 'Password'), text: 'x' })).includes('Only the person'));
    let out = await say({ action: 'type', tab, ref: ref(page, 'Name'), text: 'Søren 你好' });
    check('types, after asking', out.includes('Søren 你好') && asked.length === 1, out);
    out = await say({ action: 'select', tab, ref: ref(page, 'Country'), text: 'canada' });
    check('chooses from a dropdown', out.includes('Canada'), out);
    out = await say({ action: 'click', tab, ref: ref(page, 'Join now') });
    check('clicks a button', out.includes('Hello Søren 你好, Canada') && asked.length === 3, out);
    out = await say({ action: 'click', tab, ref: ref(page, 'More') });
    check('follows a link, and said where it leads', out.includes('Other page') && asked.at(-1)!.includes('It leads to: /other'), out);
    page = await say({ action: 'open', tab, url: `${base}/search` });
    allowSite(ctx.runId, `safari ${base}`);
    const told = asked.length;
    out = await say({ action: 'type', tab, ref: ref(page, 'Find'), text: 'tea', enter: true });
    check('on an allowed site it searches without asking', out.includes('found tea') && asked.length === told, out);
    out = await say({ action: 'screenshot', tab });
    console.log('     picture:', out.slice(0, 160).replaceAll('\n', ' '));
    out = await say({ action: 'read', tab: 999999 });
    check('refuses a window it did not open', !out.includes('<web_page'), out);
  } finally {
    if (tab) check('closes its window', (await say({ action: 'close', tab })).includes('Closed'));
    site.close();
  }
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
}
void main().catch((error: unknown) => { console.error(error); process.exit(1); });
