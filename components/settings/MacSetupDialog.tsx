'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Circle, ExternalLink, LoaderCircle, RotateCcw, SkipForward } from 'lucide-react';
import { Button, Dialog, IconButton } from '@/components/ui';
import type { MacControlView } from '@/lib/mac-control/helper';

type Permission = 'accessibility' | 'screen';
const STEPS: Array<{ what: Permission; name: string; page: string; why: string }> = [
  { what: 'accessibility', name: 'Let it use apps', page: 'Accessibility', why: 'To read windows as text, press buttons and type.' },
  { what: 'screen', name: 'Let it take pictures of windows', page: 'Screen & System Audio Recording', why: 'For what cannot be read as text, such as drawings.' },
];

async function send(body?: Record<string, unknown>): Promise<MacControlView> {
  const response = await fetch('/api/mac-control', body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined).catch(() => null);
  const answer = (await response?.json().catch(() => null)) as (MacControlView & { error?: string }) | null;
  if (!response?.ok || !answer) throw new Error(answer?.error ?? 'Codoptic did not answer. Try again.');
  return answer;
}

/**
 * The set-up for Mac apps, shown the first time they are needed. Without `need` it goes through both permissions, and with it
 * only that one: a page of System Settings opens by itself only for what was asked for.
 */
export function MacSetupDialog({ need, onDone, onClose }: { need?: Permission; onDone: () => void; onClose: () => void }) {
  const [view, setView] = useState<MacControlView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const opened = useRef(new Set<Permission>());
  const failures = useRef(0);
  const latest = useRef(0);

  const act = useCallback(async (body?: Record<string, unknown>) => {
    if (body) setBusy(true);
    const mine = (latest.current += 1);
    try {
      const next = await send(body);
      // An older look that answers late must not undo a newer one.
      if (mine !== latest.current) return;
      failures.current = 0;
      setView(next);
      setError(null);
    } catch (failure) {
      failures.current += 1;
      // After a few misses the look stops; the person can close and start again rather than wait on a silent poll.
      if (failures.current >= 3) setError('Codoptic is not answering. Close this and try again.');
      else if (body) setError((failure as Error).message);
    } finally {
      if (body) setBusy(false);
    }
  }, []);

  // Turning it on builds and starts the helper; pressing "Set up" was the person's choice to do so.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void act({ do: 'on' });
  }, [act]);

  const steps = STEPS.filter((item) => !need || item.what === need);
  const step = view?.running ? steps.find((item) => !view[item.what]) : undefined;
  const finished = Boolean(view?.running && !step);
  // Each settings page is opened once by itself; the button opens it again.
  useEffect(() => {
    if (!step || busy || opened.current.has(step.what)) return;
    opened.current.add(step.what);
    void act({ do: 'allow', what: step.what });
  }, [step, busy, act]);
  useEffect(() => {
    if (finished || busy) return;
    // macOS can quit the helper when a permission changes, so one that is gone is started again.
    const timer = setInterval(() => {
      if (failures.current >= 3) return clearInterval(timer);
      void act(view?.on && !view.running ? { do: 'on' } : undefined);
    }, 1_500);
    return () => clearInterval(timer);
  }, [finished, busy, view, act]);

  const enough = Boolean(view?.[need ?? 'accessibility']);
  return (
    <Dialog
      title="Set up Mac apps"
      description={need ? 'One switch in System Settings.' : 'Two switches in System Settings.'}
      onClose={onClose}
      width={520}
      actions={
        finished ? <Button icon={Check} tone="good" filled onClick={onDone}>Done</Button>
          : enough ? <Button icon={SkipForward} onClick={onDone}>Go on without this</Button>
            : undefined
      }
    >
      <ol className="grid gap-4" aria-live="polite">
        {steps.map((item) => {
          const done = Boolean(view?.[item.what]);
          const now = step?.what === item.what;
          const Icon = done ? Check : now || (!view && item === steps[0]) ? LoaderCircle : Circle;
          return (
            <li key={item.what} aria-current={now ? 'step' : undefined} className="flex gap-3">
              <Icon size={18} aria-hidden className={`mt-0.5 shrink-0 ${done ? 'text-accent-cool' : now ? 'animate-spin text-accent motion-reduce:animate-none' : 'text-ink-500'}`} />
              <div className="min-w-0 flex-1">
                <p className="font-medium text-ink-100">{item.name}{done && <span className="ml-2 text-[13px] font-normal text-accent-cool">Done</span>}</p>
                <p className="text-[13px] leading-5 text-ink-400">{item.why}</p>
                {now && (
                  <div className="mt-2 grid gap-2">
                    <p className="text-[13px] leading-5 text-ink-200">Turn on <strong>Codoptic</strong> under {item.page}. Not listed? Press + and choose it in Applications. {item.what === 'screen' ? 'Then press I turned it on: it has to start again to notice.' : 'This step then ticks itself.'}</p>
                    <div className="-ml-3.5 flex flex-wrap gap-2">
                      <IconButton icon={ExternalLink} tone="go" disabled={busy} onClick={() => void act({ do: 'allow', what: item.what })} label="Open System Settings again" tip="Open System Settings again" />
                      {item.what === 'screen' && <Button icon={RotateCcw} tone="go" disabled={busy} onClick={() => void act({ do: 'restart' })}>I turned it on</Button>}
                    </div>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {!view && !error && <p className="mt-4 text-[13px] leading-5 text-ink-400">Adding the Codoptic app. Up to 30 seconds the first time.</p>}
      {error && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <p role="alert" className="min-w-0 flex-1 text-[13px] leading-5 text-danger">{error}</p>
          <IconButton icon={RotateCcw} tone="warn" label="Try again" tip="Add the Codoptic app again" disabled={busy} onClick={() => void act({ do: 'on' })} />
        </div>
      )}
    </Dialog>
  );
}
