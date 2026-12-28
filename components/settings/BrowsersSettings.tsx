'use client';

import { NoAnswer } from './NoAnswer';
import { SavedLogins } from './SavedLogins';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Check, ChevronDown, Copy, Download, ExternalLink, FlaskConical, FolderOpen, MoreHorizontal, Plug, Star, Unplug } from 'lucide-react';
import { Button, Dialog, IconButton, Menu } from '@/components/ui';
import type { BrowserId, BrowserStatus, BrowsersView } from '@/lib/browser-bridge/types';

type Chromium = Exclude<BrowserId, 'safari'>;
const PAGE: Record<Chromium, string> = { chrome: 'chrome://extensions', edge: 'edge://extensions', brave: 'brave://extensions' };

/** One state, said in words and a colour, with what to do about it. */
function stateOf(browser: BrowserStatus, latest: string): { text: string; dot: string; next?: string } {
  if (!browser.installed) return { text: 'Not installed on this Mac', dot: 'bg-ink-500' };
  if (!browser.setUp) return { text: 'Not connected', dot: 'bg-ink-500' };
  if (browser.id === 'safari') return { text: 'On', dot: 'bg-accent-cool' };
  if (!browser.connected) return { text: 'Waiting for the extension', dot: 'bg-warn', next: `If you added it before, open ${browser.name}. Otherwise follow the steps.` };
  if (browser.paused) return { text: 'Paused', dot: 'bg-warn', next: `Press the Codoptic button in ${browser.name}'s toolbar, then Resume.` };
  if (browser.extension !== latest) return { text: 'Old extension', dot: 'bg-warn', next: 'It was loaded from another folder. Remove it from the browser and follow the steps again.' };
  return { text: browser.profiles > 1 ? `Connected, ${browser.profiles} profiles` : 'Connected', dot: 'bg-accent-cool' };
}

export function BrowsersSettings() {
  const [view, setView] = useState<BrowsersView | null>(null);
  const [guide, setGuide] = useState<Chromium | null>(null);
  const [askSafari, setAskSafari] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [said, setSaid] = useState<{ id: BrowserId; text: string; bad: boolean } | null>(null);

  const load = useCallback(async () => {
    const response = await fetch('/api/browsers', { signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (response?.ok) setView((await response.json()) as BrowsersView);
    setUnreachable(!response?.ok);
  }, []);
  useEffect(() => void load(), [load]);
  // The browser connects by itself once the extension is in, so an open guide watches until it has connected.
  const guideConnected = view?.browsers.some((b) => b.id === guide && b.connected) ?? false;
  useEffect(() => {
    if (!guide || guideConnected) return;
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 2_000);
    return () => clearInterval(timer);
  }, [guide, guideConnected, load]);

  const send = async (id: BrowserId, body: Record<string, unknown>): Promise<boolean> => {
    setBusy(`${id}:${String(body.do)}`);
    setSaid(null);
    const response = await fetch('/api/browsers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const answer = (await response?.json().catch(() => null)) as (BrowsersView & { message?: string; error?: string }) | null;
    setBusy(null);
    if (!response?.ok || !answer) {
      setSaid({ id, text: answer?.error ?? 'Codoptic did not answer. Try again.', bad: true });
      return false;
    }
    setView(answer);
    if (answer.message) setSaid({ id, text: answer.message, bad: false });
    return true;
  };

  if (!view && unreachable) return <NoAnswer onRetry={() => void load()} />;
  if (!view) return <p className="text-sm text-ink-400">Looking for browsers…</p>;
  if (!view.supported) return <p className="text-sm text-ink-300">Browser control works on a Mac for now.</p>;
  return (
    <div className="max-w-3xl space-y-6">
      <p className="text-sm leading-6 text-ink-300">
        Works in its own tabs, and you can watch or take over on the Screen tab. Asks before it acts, unless Full access is on. Never types card numbers. What it reads goes to your model.
      </p>
      <ul className="divide-y divide-ink-700 border-y border-ink-700">
        {view.browsers.map((browser) => {
          const state = stateOf(browser, view.extensionVersion);
          const isDefault = view.defaultBrowser === browser.id;
          return (
            <li key={browser.id} className="py-3">
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium text-ink-100">
                    {browser.name}
                    {isDefault && <span className="inline-flex items-center gap-1 text-[13px] font-normal text-accent"><Star size={13} aria-hidden />Used first</span>}
                  </p>
                  <p className="flex items-center gap-2 text-[13px] leading-5 text-ink-300"><span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${state.dot}`} />{state.text}</p>
                </div>
                {browser.installed && !browser.setUp && (
                  <Button icon={Plug} tone="go" busy={busy === `${browser.id}:connect`} onClick={async () => {
                    if (browser.id === 'safari') return setAskSafari(true);
                    if (await send(browser.id, { do: 'connect', browser: browser.id })) setGuide(browser.id as Chromium);
                  }}>Connect</Button>
                )}
                {browser.setUp && browser.id !== 'safari' && (!browser.connected || browser.extension !== view.extensionVersion) && guide !== browser.id && <IconButton icon={ChevronDown} label={`Show steps for ${browser.name}`} tip="Show steps" onClick={() => setGuide(browser.id as Chromium)} />}
                {browser.setUp && (browser.connected) && <IconButton icon={FlaskConical} tone="good" label={`Test ${browser.name}`} tip="Open and read a sample page" busy={busy === `${browser.id}:test`} onClick={() => void send(browser.id, { do: 'test', browser: browser.id })} />}
                {browser.setUp && (
                  <Menu
                    label={`More for ${browser.name}`}
                    items={[
                      { id: 'default', label: 'Use this one first', icon: Star, disabled: isDefault, onSelect: () => void send(browser.id, { do: 'default', browser: browser.id }) },
                      { id: 'off', label: browser.id === 'safari' ? 'Turn off' : 'Disconnect', hint: browser.id === 'safari' ? 'Then turn off Allow JavaScript from Apple Events in Safari too.' : 'You can also remove the extension in the browser.', icon: Unplug, tone: 'stop', separated: true, onSelect: () => { setGuide(null); void send(browser.id, { do: 'disconnect', browser: browser.id }); } },
                    ]}
                    trigger={(props) => <IconButton {...props} icon={MoreHorizontal} label={`More for ${browser.name}`} />}
                  />
                )}
              </div>
              {state.next && guide !== browser.id && <p className="mt-1 text-[13px] leading-5 text-ink-400">{state.next}</p>}
              {said?.id === browser.id && <p role={said.bad ? 'alert' : 'status'} className={`mt-2 text-[13px] leading-5 ${said.bad ? 'text-danger' : 'text-accent-cool'}`}>{said.text}</p>}
              {guide === browser.id && <Guide browser={browser} view={view} done={browser.connected} onOpen={() => void send(browser.id, { do: 'openExtensions', browser: browser.id })} onFolder={() => void send(browser.id, { do: 'showFolder' })} onClose={() => setGuide(null)} />}
            </li>
          );
        })}
      </ul>
      <p className="text-[13px] leading-5 text-ink-400">
        To use an open tab: Codoptic button in the toolbar, then <span className="text-ink-200">Let Codoptic use this tab</span>.
      </p>
      <SavedLogins logins={view.logins ?? []} onView={setView} />
      {askSafari && (
        <Dialog
          title="Let Codoptic use Safari?"
          description="Safari uses Apple's scripting. Needs a Safari setting, below."
          onClose={() => setAskSafari(false)}
          actions={<><Button onClick={() => setAskSafari(false)}>Cancel</Button><Button tone="go" filled busy={busy === 'safari:connect'} onClick={async () => { if (await send('safari', { do: 'connect', browser: 'safari' })) setAskSafari(false); }}>Turn on</Button></>}
        >
          <div className="space-y-3 text-sm leading-6 text-ink-200">
            <p className="text-warn">Any allowed app can run code in your signed-in pages while this is on. Turn it off afterwards.</p>
            <ol className="list-decimal space-y-1 pl-5">
              <li>In Safari, open Settings, then Advanced, and turn on <strong>Show features for web developers</strong>.</li>
              <li>In the Developer tab, turn on <strong>Allow JavaScript from Apple Events</strong>.</li>
              <li>Turn it on here, then press the test button. macOS asks once whether Codoptic may control Safari.</li>
            </ol>
            <p className="text-ink-400">Works only in windows it opened. Chrome works better than Safari.</p>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function Guide({ browser, view, done, onOpen, onFolder, onClose }: { browser: BrowserStatus; view: BrowsersView; done: boolean; onOpen: () => void; onFolder: () => void; onClose: () => void }) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const page = PAGE[browser.id as Chromium];
  const copy = () => {
    const write = navigator.clipboard?.writeText(view.extensionFolder);
    if (!write) return setCopied('no');
    write.then(() => {
      setCopied('yes');
      window.setTimeout(() => setCopied(null), 2_000);
    }, () => setCopied('no'));
  };
  if (done)
    return (
      <div role="status" className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-accent-cool/10 p-4 text-sm text-ink-100">
        <span className="flex items-center gap-2"><Check size={18} className="text-accent-cool" aria-hidden />{browser.name} is connected.</span>
        <Button onClick={onClose}>Done</Button>
      </div>
    );
  return (
    <div className="mt-3 rounded-lg bg-ink-900 p-4">
      <ol className="space-y-6">
        <Step n={1} title="Turn on Developer mode" picture="developer-mode" alt="The extensions page with the Developer mode switch on, at the top right">
          <p>Open the extensions page in the profile you want the agent to use, and turn on <strong>Developer mode</strong>.</p>
          <div className="flex flex-wrap items-center gap-2"><Button icon={ExternalLink} tone="go" filled onClick={onOpen}>Open {browser.name}</Button><span className="text-ink-400">If it opens another page, go to {page}</span></div>
        </Step>
        <Step n={2} title="Add the extension" picture="load-unpacked" alt="The Load unpacked button on the extensions page">
          <p>Show the folder in Finder, then drag it onto the extensions page.</p>
          <Button icon={FolderOpen} tone="go" filled onClick={onFolder}>Show folder</Button>
          <p>Or press <strong>Load unpacked</strong>, then Shift+Command+G, and paste the path. The folder is hidden, so you won&apos;t see it by browsing.</p>
          <div className="flex items-center gap-1 rounded-md bg-ink-950 pl-3">
            <code className="min-w-0 flex-1 truncate text-[13px] text-ink-200" title={view.extensionFolder}>{view.extensionFolder}</code>
            <IconButton icon={copied === 'yes' ? Check : Copy} tone={copied === 'yes' ? 'good' : 'plain'} label={copied === 'yes' ? 'Copied' : 'Copy the folder path'} onClick={copy} />
          </div>
          {copied === 'no' && <p role="alert" className="text-[13px] text-danger">Could not copy. Select the path and copy it.</p>}
          <p className="text-ink-400">Using another copy? <a href="/api/browsers/extension" download className="inline-flex items-center gap-1 text-accent underline underline-offset-2"><Download size={14} aria-hidden />Download it as a zip</a>. The folder above updates itself; a download does not.</p>
        </Step>
        <Step n={3} title="Wait for the green dot" picture="popup" alt="The Codoptic button's menu in the toolbar, saying it is connected">
          <p>Pin the Codoptic button in the toolbar so you can pause the agent at any time.</p>
          <p role="status" className="flex items-center gap-2 text-ink-300"><span aria-hidden className="h-2 w-2 animate-pulse rounded-full bg-warn motion-reduce:animate-none" />Waiting for {browser.name}…</p>
        </Step>
      </ol>
      <div className="mt-4 flex justify-end"><Button onClick={onClose}>Finish later</Button></div>
    </div>
  );
}

function Step({ n, title, picture, alt, children }: { n: number; title: string; picture: string; alt: string; children: ReactNode }) {
  return (
    <li className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_260px] sm:gap-5">
      <div className="min-w-0 space-y-2 text-[13px] leading-5 text-ink-200">
        <h3 className="text-sm font-semibold text-ink-100">{n}. {title}</h3>
        {children}
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`/guides/browsers/${picture}.png`} alt={alt} width={624} height={360} loading="lazy" className="h-auto w-full max-w-[320px] rounded-md border border-ink-700" />
    </li>
  );
}
