/**
 * The real Mac helper. Usage: tsx scripts/live/mac-probe.ts [--use]
 * Plain: builds, starts and stops it, and checks what it does without permission. --use: works in TextEdit, in a document
 * it makes and closes without saving; needs Accessibility allowed for the helper in Codoptic's Settings.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const useIt = process.argv.includes('--use');
const dir = useIt ? null : mkdtempSync(path.join(os.tmpdir(), 'cmp-'));
if (dir) process.env.CODOPTIC_STATE_DIR = dir;

async function main(): Promise<void> {
  const { helper, setMacControl, macControlView, stopMacControl, grantAccess } = await import('@/lib/mac-control/helper');
  const { computer } = await import('@/lib/code-space/runtime/tools/computerTool');
  let failed = 0;
  const check = (name: string, ok: boolean, detail = '') => {
    if (!ok) failed += 1;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     ${detail.slice(0, 700)}`}`);
  };
  const started = Date.now();
  if (dir) await setMacControl(true);
  const rpc = await helper();
  console.log(`     started in ${Date.now() - started} ms`, JSON.stringify(await macControlView()));
  const ctx = { root: os.tmpdir(), runId: 'probe', sessionId: 'probe', autonomy: 'full_access_local', artifacts: new Map(), emitRuntime: async () => undefined, imageInput: true };
  const asked: string[] = [];
  const host = { decide: () => ({ permission: 'auto' }), parkApproval: async (call: { input: { command: string } }) => { asked.push(call.input.command); return null; } };
  const use = async (input: Record<string, unknown>) => (await computer(host as never, { id: 'c', name: 'computer', input } as never, ctx as never));
  const say = async (input: Record<string, unknown>) => (await use(input)).content;
  try {
    const list = await say({ action: 'apps' });
    check('lists apps, without the ones off limits', list.includes('Notes') && !/Terminal|Passwords|System Settings|Google Chrome/.test(list), list);
    check('refuses a terminal', (await say({ action: 'read', app: 'Terminal' })).includes('may not use it'));
    if (!useIt) {
      const { accessibility } = await rpc.send<{ accessibility: boolean }>('status');
      const read = await say({ action: 'read', app: 'Notes' });
      check('without permission it offers the set-up and does nothing', accessibility || read.includes('still not set up'), read);
    } else {
      grantAccess('probe', 'com.apple.TextEdit', 'control');
      const T = { app: 'TextEdit' };
      await say({ action: 'open', ...T });
      let out = await say({ action: 'menu', ...T, path: 'File > New' });
      const area = /\[(m\d+)\] text area/.exec(out)?.[1] ?? 'none';
      check('uses a menu', area !== 'none', out);
      out = await say({ action: 'type', ...T, ref: area, text: 'Hello from Codoptic.' });
      check('types into a document, in the background', out.includes('Hello from Codoptic.'), out);
      out = await say({ action: 'type', ...T, ref: /\[(m\d+)\] text area/.exec(out)?.[1], text: ' Søren 你好' });
      check('adds to a document instead of replacing it', /Hello from Codoptic.*Søren 你好|Søren 你好.*Hello from Codoptic/.test(out), out);
      out = await say({ action: 'menu', ...T, path: 'File > Nonsense' });
      check('lists the choices when a menu item is wrong', out.includes('The choices are:') && out.includes('Close'), out);
      out = await say({ action: 'menu', ...T, path: 'TextEdit > Services' });
      check('will not use the Services menu', out.includes('may not be used'), out);
      out = await say({ action: 'key', ...T, key: 'cmd+shift+boom' });
      check('refuses an unknown key', out.includes('Keys:'), out);
      out = await say({ action: 'type', ...T, ref: /\[(m\d+)\] text area/.exec(out.includes('text area') ? out : await say({ action: 'read', ...T }))?.[1], text: 'Hello from Codoptic, again.', replace: true });
      check('replaces a document when asked to', /= "Hello from Codoptic, again\."/.test(out), out);
      const shot = await use({ action: 'screenshot', ...T });
      check('takes a picture, or says what to allow', (shot.images?.length ?? 0) === 1 || shot.content.includes('Settings, Mac apps'), shot.content);
      out = await say({ action: 'key', ...T, key: 'cmd+w' });
      const drop = /\[(m\d+)\] button "(?:Delete|Don.t Save)"/.exec(out)?.[1];
      check('keys reach the app, and its dialog is read', Boolean(drop), out);
      if (drop) check('presses a button in a dialog', !(await say({ action: 'press', ...T, ref: drop })).includes('Hello from Codoptic, again'));
      // Test documents an earlier run left open, closed through the menu, which macOS greys out for an app in the background.
      for (let i = 0; i < 4; i += 1) {
        out = await say({ action: 'read', ...T });
        if (!/text area[^\n]*Hello from Codoptic/.test(out)) break;
        out = await say({ action: 'menu', ...T, path: 'File > Close' });
        const discard = /\[(m\d+)\] button "(?:Delete|Don.t Save)"/.exec(out)?.[1];
        check('closes a document through the menu', Boolean(discard), out);
        if (!discard) break;
        await say({ action: 'press', ...T, ref: discard });
      }
    }
  } finally {
    if (dir) await setMacControl(false);
    await stopMacControl();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
}
void main().catch((error: unknown) => { console.error(error); process.exit(1); });
