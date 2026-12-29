'use client';

import { AppWindow, Bot, Check, ChevronDown, ExternalLink, FlaskConical, Globe, Hand, Keyboard, Loader2, MonitorPlay, Users, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Button, ErrorLine, IconButton, Menu, Segmented } from '@/components/ui';
import type { ControlMode, PageBox, PersonInput } from '@/lib/live-view/types';
import { useScreen } from './useScreen';

const KIND = { browser: Globe, tests: FlaskConical, app: AppWindow } as const;
const SPECIAL = new Set(['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);
const TWICE_MS = 500;
const ESCAPE_MS = 1_000;

/** What the agent sees in a browser or an app, live, with its pointer; and the way to use the page yourself, alone or alongside it. */
export function ScreenPane({ address, touch = false }: { address: string | null; touch?: boolean }) {
  const picture = useRef<HTMLImageElement>(null);
  const latest = useRef('');
  const paint = () => { if (picture.current && latest.current) picture.current.src = latest.current; };
  const { state, size, over, lost, stopped, retry, problem, setMode, pick, reveal, skip, input } = useScreen(address, (frame) => {
    latest.current = `data:image/jpeg;base64,${frame.data}`;
    paint();
  });
  // The first picture arrives before there is anything to draw it on.
  useLayoutEffect(paint, [size]);
  const surface = useRef<HTMLDivElement>(null);
  const keys = useRef<HTMLTextAreaElement>(null);
  const [mine, setMine] = useState<{ x: number; y: number } | null>(null);
  const [typing, setTyping] = useState(false);
  const [agent, setAgent] = useState<{ x: number; y: number } | null>(null);
  const held = useRef<{ x: number; y: number; moved: boolean; button: 'left' | 'right'; count: number } | null>(null);
  const clicked = useRef({ at: 0, x: 0, y: 0, count: 0 });
  const escaped = useRef(0);

  const source = state.sources.find((item) => item.id === state.current);
  const canUse = Boolean(source?.usable) && !over;
  const using = canUse && state.mode !== 'agent';
  const { doing } = state;
  // Before the next one, which places the pointer on the page just opened.
  useEffect(() => setAgent(null), [state.current]);
  // The pointer stays where the agent last used it while it reads or thinks.
  useEffect(() => { if (doing?.x !== undefined && doing.y !== undefined) setAgent({ x: doing.x, y: doing.y }); }, [doing]);
  useEffect(() => { if (!using) setMine(null); }, [using]);

  const at = (event: { clientX: number; clientY: number }) => {
    const box = surface.current!.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * size!.width;
    const y = Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)) * size!.height;
    return { x: Math.round(x), y: Math.round(y) };
  };
  const press = (place: { x: number; y: number }, button: 'left' | 'right') => {
    const last = clicked.current;
    const again = Date.now() - last.at < TWICE_MS && Math.hypot(place.x - last.x, place.y - last.y) < 8;
    clicked.current = { at: Date.now(), ...place, count: again ? Math.min(3, last.count + 1) : 1 };
    return { ...place, button, count: clicked.current.count };
  };
  const down = (event: PointerEvent) => {
    if (!using || !size || event.button === 1) return;
    event.preventDefault();
    surface.current?.setPointerCapture(event.pointerId);
    const place = at(event);
    setMine(place);
    const button = event.button === 2 ? 'right' : 'left';
    // A finger that moves is scrolling, so nothing is pressed until it lifts where it landed.
    if (event.pointerType === 'touch') held.current = { x: event.clientX, y: event.clientY, moved: false, button, count: 1 };
    else {
      const next = press(place, button);
      held.current = { x: event.clientX, y: event.clientY, moved: false, button, count: next.count };
      input({ kind: 'down', ...next });
      keys.current?.focus({ preventScroll: true });
    }
  };
  const move = (event: PointerEvent) => {
    if (!using || !size) return;
    const place = at(event);
    setMine(place);
    if (event.pointerType !== 'touch') return input({ kind: held.current ? 'drag' : 'move', ...place });
    const from = held.current;
    if (!from || (!from.moved && Math.hypot(event.clientX - from.x, event.clientY - from.y) < 8)) return;
    const scale = size.width / surface.current!.getBoundingClientRect().width;
    input({ kind: 'wheel', ...place, dx: Math.round((from.x - event.clientX) * scale), dy: Math.round((from.y - event.clientY) * scale) });
    held.current = { ...from, x: event.clientX, y: event.clientY, moved: true };
  };
  const up = (event: PointerEvent) => {
    const from = held.current;
    held.current = null;
    if (!using || !size || !from) return;
    const place = at(event);
    if (event.pointerType !== 'touch') return input({ kind: 'up', ...place, button: from.button, count: from.count });
    if (from.moved) return;
    const next = press(place, 'left');
    input({ kind: 'down', ...next });
    input({ kind: 'up', ...next });
  };
  // React listens for the wheel in a way that cannot stop the panel itself from scrolling.
  const wheel = useRef<(event: WheelEvent) => void>(() => undefined);
  useLayoutEffect(() => {
    wheel.current = (event) => {
      if (!using || !size) return;
      event.preventDefault();
      input({ kind: 'wheel', ...at(event), dx: Math.round(event.deltaX), dy: Math.round(event.deltaY) });
    };
  });
  useEffect(() => {
    const el = surface.current;
    const listen = (event: WheelEvent) => wheel.current(event);
    el?.addEventListener('wheel', listen, { passive: false });
    return () => el?.removeEventListener('wheel', listen);
  }, [size]);

  const key = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    event.stopPropagation();
    if (event.key === 'Escape') {
      if (Date.now() - escaped.current < ESCAPE_MS) {
        escaped.current = 0;
        keys.current?.blur();
        return setMode('agent');
      }
      escaped.current = Date.now();
    }
    const combo = [event.metaKey && 'cmd', event.ctrlKey && 'ctrl', event.altKey && 'alt', event.shiftKey && 'shift'].filter(Boolean) as string[];
    const command = event.metaKey || event.ctrlKey;
    // Paste comes in as text, from this Mac's own clipboard, through the field below.
    if (command && /^[vcx]$/i.test(event.key)) return;
    if (!SPECIAL.has(event.key) && !(command && /^[a-z0-9]$/i.test(event.key))) return;
    event.preventDefault();
    input({ kind: 'key', key: [...combo, event.key].join('+') });
  };
  const typed = () => {
    const field = keys.current!;
    if (!field.value) return;
    input({ kind: 'text', text: field.value });
    field.value = '';
  };

  const change = (mode: ControlMode) => {
    setMode(mode);
    if (mode !== 'agent' && !touch) keys.current?.focus({ preventScroll: true });
  };
  const Icon = source ? KIND[source.kind] : MonitorPlay;
  const place = (point: { x: number; y: number }) => ({ left: `${(point.x / size!.width) * 100}%`, top: `${(point.y / size!.height) * 100}%` });

  return (
    <section aria-label="Live screen" className="flex min-h-0 flex-1 flex-col bg-ink-900">
      <div className="flex min-h-11 shrink-0 items-center gap-2 border-b border-ink-700 px-3">
        <Icon size={16} aria-hidden className="shrink-0 text-ink-400" />
        <p className="min-w-0 flex-1 truncate text-[13px] text-ink-300" title={source?.url || undefined}>
          {source ? <><span className="font-medium text-ink-100">{source.where}</span>{source.url ? ` ${source.url.replace(/^https?:\/\//, '').replace(/\/$/, '')}` : ''}</> : over ? 'The run is over' : 'Nothing on screen'}
        </p>
        {state.sources.length > 1 && (
          <Menu
            label="What to show"
            items={state.sources.map((item) => ({ id: item.id, label: item.title || item.url.replace(/^https?:\/\//, '') || item.where, hint: item.where, icon: KIND[item.kind], disabled: item.id === state.current, onSelect: () => pick(item.id) }))}
            trigger={(props) => <IconButton {...props} icon={ChevronDown} label={`Show another of ${state.sources.length}`} side="bottom" />}
          />
        )}
        {source?.revealable && !touch && <IconButton icon={ExternalLink} label={`Show in ${source.where}`} side="bottom" onClick={reveal} />}
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-ink-950 [container-type:size]">
        {size ? (
          <div
            ref={surface}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={(event) => { if (held.current) held.current.moved = true; up(event); }}
            onPointerLeave={() => { if (!held.current) setMine(null); }}
            onContextMenu={(event) => using && event.preventDefault()}
            className={`relative select-none overflow-hidden ${using ? `touch-none cursor-none ring-2 ring-inset ${state.mode === 'person' ? 'ring-accent-warm' : 'ring-accent-cool'}` : ''} ${over || !source ? 'opacity-50' : ''}`}
            style={{ aspectRatio: `${size.width} / ${size.height}`, width: `min(100cqw, ${(100 * size.width) / size.height}cqh)` }}
          >
            <img ref={picture} alt={source ? `Live picture of ${source.title || source.where}` : 'The last picture'} width={size.width} height={size.height} draggable={false} className={`pointer-events-none block h-full w-full`} />
            {agent && source && !over && <Pointer name="Agent" className="text-accent transition-[left,top] duration-300 ease-out motion-reduce:transition-none" style={place(agent)} pressed={doing?.press} pressKey={doing ? `${doing.words}${doing.x}` : ''} />}
            {using && mine && <Pointer name="You" className="text-accent-warm" style={place(mine)} />}
          </div>
        ) : (
          <div className="max-w-xs px-6 text-center text-[13px] leading-5 text-ink-400">
            {source?.note ?? (source ? <span role="status" className="inline-flex items-center gap-2"><Loader2 size={16} aria-hidden className="animate-spin" />Waiting for the first picture…</span> : over ? 'Nothing was on screen when the run ended.' : 'When the agent uses a browser or a Mac app, you watch it here and can take over.')}
          </div>
        )}
        {state.box && using && <PageQuestion key={state.box.message} box={state.box} where={source?.url ?? ''} touch={touch} onAnswer={(ok, text) => { input({ kind: 'answer', ok, ...(text === undefined ? {} : { text }) }); if (!touch) keys.current?.focus({ preventScroll: true }); }} />}
        {lost && !over && <p role="status" className="absolute inset-x-0 top-0 bg-warn/15 px-3 py-1.5 text-center text-[13px] text-warn">Lost the line. Trying again…</p>}
        {/* What the person types goes through this field, so that accents, other alphabets, paste and a phone's keyboard all work. */}
        <textarea
          ref={keys}
          aria-label="Type into the live page. Press Escape twice to hand back."
          tabIndex={using ? 0 : -1}
          disabled={!using}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          data-1p-ignore
          onFocus={() => setTyping(true)}
          onBlur={() => setTyping(false)}
          onKeyDown={key}
          onInput={(event) => { if (!(event.nativeEvent as InputEvent).isComposing) typed(); }}
          onCompositionEnd={typed}
          className="pointer-events-none absolute bottom-0 left-0 h-px w-px resize-none text-base opacity-0"
        />
      </div>

      <div className="shrink-0 space-y-2 border-t border-ink-700 px-3 py-2">
        <ErrorLine message={stopped ? 'The live screen has stopped.' : null} onRetry={retry} />
        <p aria-live="polite" title={state.need} className={`text-[13px] leading-5 text-ink-300 ${state.need ? 'line-clamp-2' : 'truncate'}`}>
          {problem ? <span role="alert" className="text-danger">{problem}</span>
            : state.need && !(touch && typing) ? <span className="font-medium text-accent-warm">Your turn: {state.need}</span>
            : touch && using && !typing ? 'Tap a field, then the keyboard button, to type.'
              : state.waiting ? <span className="text-accent-warm">The agent is waiting for you.{touch ? '' : ' Press Esc twice to hand back.'}</span>
              : state.mode === 'person' ? touch ? 'You have the page. What you type stays private.' : 'What you type stays private. Press Esc twice to hand back.'
                : typing && using ? 'Typing goes to the page. Press Esc twice to leave.'
                  : doing?.words ?? (source ? 'Watching' : '\u00a0')}
        </p>
        {canUse && (
          <div className="flex items-center gap-2">
            {/* With the page in hand there are only two ways on, and a phone has no room for more. */}
            {state.mode === 'person' ? <Button icon={Users} onClick={() => change('together')}>Together</Button> : (
              <Segmented<ControlMode>
                label="Who uses the page"
                value={state.mode}
                onChange={change}
                className="min-w-0 flex-1"
                options={[{ id: 'agent', label: 'Agent', icon: Bot }, { id: 'together', label: 'Together', icon: Users }, { id: 'person', label: 'Take over', icon: Hand }]}
              />
            )}
            {touch && using && <IconButton icon={Keyboard} label="Type on the page" className="!h-11 !w-11" onClick={() => keys.current?.focus()} />}
            {state.need && <IconButton icon={X} label="Skip it" tone="stop" className={`ml-auto ${touch ? '!h-11 !w-11' : ''}`} onClick={skip} />}
            {state.mode === 'person' && <Button icon={state.need ? Check : Bot} tone="go" filled className={state.need ? '' : 'ml-auto'} onClick={() => change('agent')}>{state.need ? 'Done' : 'Hand back'}</Button>}
          </div>
        )}
      </div>
    </section>
  );
}

function Pointer({ name, className, style, pressed, pressKey }: { name: string; className: string; style: { left: string; top: string }; pressed?: boolean; pressKey?: string }) {
  return (
    <div aria-hidden className={`pointer-events-none absolute z-10 ${className}`} style={style}>
      {pressed && <span key={pressKey} className="absolute -left-4 -top-4 h-8 w-8 rounded-full border-2 border-current opacity-0 motion-safe:animate-[screen-press_450ms_ease-out]" />}
      <svg width="18" height="22" viewBox="0 0 18 22" className="block drop-shadow"><path d="M1 1v17l4.6-4.2 3 6.6 3-1.3-3-6.5H15z" fill="currentColor" stroke="white" strokeWidth="1.4" strokeLinejoin="round" /></svg>
      <span className="absolute left-4 top-4 rounded-md bg-current px-1.5 text-[13px] font-medium leading-5"><span className="text-on-accent">{name}</span></span>
    </div>
  );
}

/** A small live picture for the phone's run page: tapped, it opens the whole view. */
export function ScreenPeek({ address, onOpen }: { address: string; onOpen: () => void }) {
  const picture = useRef<HTMLImageElement>(null);
  const { state } = useScreen(address, (frame) => { if (picture.current) picture.current.src = `data:image/jpeg;base64,${frame.data}`; });
  const source = state.sources.find((item) => item.id === state.current);
  return (
    <button type="button" onClick={onOpen} className="flex min-h-16 w-full items-center gap-3 overflow-hidden rounded-xl border border-ink-700 text-left active:bg-ink-800">
      <span className="flex h-16 w-24 shrink-0 items-center justify-center overflow-hidden bg-ink-950"><img ref={picture} alt="" width={96} height={64} src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=" className="h-full w-full object-cover object-top" /></span>
      <span className="min-w-0 flex-1 pr-3"><span className="block text-sm font-medium text-ink-100">{state.waiting ? 'Waiting for you' : 'Live screen'}</span><span className="block truncate text-[13px] leading-5 text-ink-400">{state.doing?.words ?? source?.where ?? 'Connecting…'}</span></span>
    </button>
  );
}

/** A box the page put up after the person's own click. A picture of the page does not show it, so it is asked here. */
function PageQuestion({ box, where, touch, onAnswer }: { box: PageBox; where: string; touch?: boolean; onAnswer: (ok: boolean, text?: string) => void }) {
  const [text, setText] = useState(box.value);
  const size = touch ? 'min-h-11' : '';
  return (
    <form
      role="alertdialog"
      aria-label="The page asks"
      onSubmit={(event) => { event.preventDefault(); onAnswer(true, box.kind === 'prompt' ? text : undefined); }}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onAnswer(false); } }}
      className="absolute inset-x-3 top-3 mx-auto max-w-sm space-y-3 rounded-xl border border-ink-600 bg-ink-850 p-4 shadow-lg"
    >
      <p className="truncate text-[13px] text-ink-400">{where.replace(/^https?:\/\//, '').split('/')[0]} asks</p>
      <p className="max-h-40 overflow-y-auto whitespace-pre-line break-words text-sm leading-5 text-ink-100">{box.message || 'Go on?'}</p>
      {box.kind === 'prompt' && <input autoFocus value={text} onChange={(event) => setText(event.target.value)} aria-label="Your answer" className={`w-full rounded-md border border-ink-600 bg-ink-950 px-3 text-base text-ink-100 ${touch ? 'h-11' : 'h-9'}`} />}
      <div className="flex justify-end gap-2">
        {box.kind !== 'alert' && <Button className={size} onClick={() => onAnswer(false)}>Cancel</Button>}
        <Button type="submit" tone="go" filled className={size} autoFocus={box.kind !== 'prompt'}>OK</Button>
      </div>
    </form>
  );
}
