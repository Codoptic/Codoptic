/**
 * The picker drawn over one shared tab. Its box, label, numbered marks and note live in a closed shadow root, so the page's
 * own markup is never changed. Clicks, keys and the pointer are caught before the page sees them, except the page's own
 * scrolling. Each pick is sent to the extension's background script, which takes the picture and passes it on to Codoptic.
 * Loaded after redact.js and pointCollect.js; calling it again restarts it.
 */
(function () {
  if (globalThis.__codopticPointer) globalThis.__codopticPointer.stop();
  const P = globalThis.CodopticPoint;
  const MARK_CSS = `
    :host { all: initial; }
    [hidden] { display: none !important; }
    .box { position: fixed; border: 2px solid #2563eb; background: rgba(37, 99, 235, 0.08); border-radius: 3px; pointer-events: none; }
    .label { position: fixed; background: #1e3a8a; color: #fff; font: 12px/1.3 system-ui, sans-serif; padding: 2px 6px; border-radius: 4px; white-space: nowrap; pointer-events: none; }
    .mark { position: fixed; min-width: 20px; height: 20px; padding: 0 5px; box-sizing: border-box; border-radius: 10px; background: #2563eb; color: #fff; font: 700 11px/20px system-ui, sans-serif; text-align: center; pointer-events: none; }
    .note { position: fixed; width: 290px; box-sizing: border-box; background: #fff; color: #111827; border: 1px solid #94a3b8; border-radius: 8px; padding: 8px; box-shadow: 0 8px 24px rgba(15, 23, 42, 0.25); font: 13px/1.4 system-ui, sans-serif; pointer-events: auto; }
    textarea { width: 100%; box-sizing: border-box; font: 13px/1.4 system-ui, sans-serif; padding: 6px 8px; border: 1px solid #cbd5e1; border-radius: 6px; resize: none; }
    .hint { color: #475569; font-size: 11px; margin-top: 4px; }
    .bar { position: fixed; left: 50%; bottom: 12px; transform: translateX(-50%); background: #0f172a; color: #fff; font: 12px/1.3 system-ui, sans-serif; padding: 6px 12px; border-radius: 999px; white-space: nowrap; pointer-events: none; }
  `;
  const send = (message) => { try { chrome.runtime.sendMessage({ codopticPoint: message }); } catch { /* the extension is reloading */ } };

  let active = false;
  let focusTimer = null;
  let hovered = null;
  let selected = null;
  let noteFor = null;
  const marks = [];
  let host = null;
  let root = null;
  let boxEl, labelEl, marksEl, noteEl, textEl;
  const listeners = [];
  const on = (type, fn, options) => { window.addEventListener(type, fn, options); listeners.push([type, fn, options]); };

  function build() {
    host = document.createElement('div');
    host.setAttribute('data-codoptic-pointer', '');
    host.style.cssText = 'all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483647;';
    root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = MARK_CSS;
    boxEl = document.createElement('div'); boxEl.className = 'box'; boxEl.hidden = true;
    labelEl = document.createElement('div'); labelEl.className = 'label'; labelEl.hidden = true;
    marksEl = document.createElement('div');
    noteEl = document.createElement('div'); noteEl.className = 'note'; noteEl.hidden = true;
    textEl = document.createElement('textarea'); textEl.rows = 2; textEl.maxLength = 300; textEl.placeholder = 'What should change?';
    const hint = document.createElement('div'); hint.className = 'hint'; hint.textContent = 'Enter adds it · Esc cancels';
    noteEl.append(textEl, hint);
    const bar = document.createElement('div'); bar.className = 'bar';
    bar.textContent = 'Click the element to point at it · ↑ parent · ↓ child · Esc to finish';
    root.append(style, boxEl, labelEl, marksEl, noteEl, bar);
    document.documentElement.appendChild(host);
  }

  // The shadow root is closed, so a listener on the window sees a click in the note as aimed at the host itself.
  const inside = (event) => event.target === host;
  const targetAt = (x, y) => document.elementsFromPoint(x, y).find((el) => el !== host && el !== document.documentElement) ?? null;

  function show(el) {
    if (!el) return;
    const r = el.getBoundingClientRect();
    Object.assign(boxEl.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    boxEl.hidden = false;
    const name = P.nameOf(el, document);
    labelEl.textContent = `${el.tagName.toLowerCase()}${name ? ` “${name.slice(0, 60)}”` : ''} · ${Math.round(r.width)}×${Math.round(r.height)}`;
    labelEl.style.left = `${Math.max(0, r.left)}px`;
    labelEl.style.top = `${Math.max(0, r.top - 24)}px`;
    labelEl.hidden = false;
  }

  function reflow() {
    marksEl.textContent = '';
    marks.forEach((mark) => {
      if (!mark.el.isConnected) return;
      const r = mark.el.getBoundingClientRect();
      const node = document.createElement('div');
      node.className = 'mark';
      node.textContent = String(mark.n);
      node.style.left = `${Math.max(0, r.left - 10)}px`;
      node.style.top = `${Math.max(0, r.top - 10)}px`;
      marksEl.appendChild(node);
    });
    if (hovered && !noteFor) show(selected ?? hovered);
  }

  function openNote(el) {
    noteFor = el;
    const r = el.getBoundingClientRect();
    noteEl.style.left = `${Math.min(Math.max(8, r.left), window.innerWidth - 300)}px`;
    noteEl.style.top = `${Math.min(r.bottom + 8, window.innerHeight - 110)}px`;
    noteEl.hidden = false;
    textEl.value = '';
    textEl.focus({ preventScroll: true });
  }
  function closeNote() {
    noteFor = null;
    noteEl.hidden = true;
  }

  /** The place of this frame in each frame above it, out to the top window. Same-site frames only, so each is readable. */
  function frameSteps() {
    const steps = [];
    let w = window;
    for (let i = 0; w !== w.top && i < 10; i += 1) {
      const frame = w.frameElement;
      if (!frame) break;
      const r = frame.getBoundingClientRect();
      steps.push({ left: r.left + frame.clientLeft, top: r.top + frame.clientTop });
      w = w.parent;
    }
    return steps;
  }

  function save() {
    const el = noteFor;
    if (!el || !el.isConnected) return closeNote();
    const data = P.collect(el, { url: location.href, title: document.title });
    const r = el.getBoundingClientRect();
    const blanks = P.blanksWithin(el).map((b) => ({ x: b.x, y: b.y, width: b.width, height: b.height }));
    // The box and blanks are in this frame; the extension moves them into the top window with the steps.
    const top = window.top;
    send({
      kind: 'pick', ...data, note: textEl.value.trim(), box: { x: r.left, y: r.top, width: r.width, height: r.height },
      vw: top.innerWidth, vh: top.innerHeight, dpr: window.devicePixelRatio || 1, blanks, frames: frameSteps(),
    });
    marks.push({ el, n: marks.length + 1 });
    closeNote();
    reflow();
  }

  function onMove(event) {
    if (noteFor) return;
    const el = targetAt(event.clientX, event.clientY);
    if (!el) return;
    hovered = el;
    selected = el;
    show(el);
  }

  function onPointer(event) {
    if (!active || inside(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type !== 'click') return;
    if (noteFor) return closeNote();
    const el = selected ?? hovered;
    if (el) openNote(el);
  }

  /**
   * A click in a frame from another site goes to that frame, and no event of this page sees it. Focus is where it lands, so the
   * top window looks at it while pointing is on, and says so once for each such frame. Same-site frames have their own picker.
   */
  let noticedFrame = null;
  function checkFocus() {
    if (!active || noteFor || window !== window.top) return;
    const frame = document.activeElement;
    if (frame && frame.tagName === 'IFRAME' && frame.contentDocument === null) {
      if (frame !== noticedFrame) send({ kind: 'notice', why: 'otherSite' });
      noticedFrame = frame;
    } else {
      noticedFrame = null;
    }
  }

  function onKey(event) {
    if (!active) return;
    // Keys typed into the note reach the window retargeted to the host, as the note is in the closed root.
    const typing = Boolean(noteFor) && event.target === host;
    if (typing) {
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); save(); }
      else if (event.key === 'Escape') { event.preventDefault(); closeNote(); }
      return;
    }
    event.stopImmediatePropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      if (noteFor) return closeNote();
      return end(true);
    }
    if (noteFor) return;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const base = selected ?? hovered;
      if (!base) return;
      const next = event.key === 'ArrowUp' ? base.parentElement : base.firstElementChild;
      if (next && next !== document.documentElement) { selected = next; show(next); }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const el = selected ?? hovered;
      if (el) openNote(el);
    }
  }

  function setActive(on) {
    active = on;
    host.style.display = on ? '' : 'none';
  }

  function start() {
    if (active) return;
    if (!host) build();
    active = true;
    setActive(true);
    on('mousemove', onMove, { capture: true, passive: true });
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'auxclick', 'contextmenu', 'dblclick']) on(type, onPointer, { capture: true });
    on('keydown', onKey, { capture: true });
    on('scroll', reflow, { capture: true, passive: true });
    focusTimer = setInterval(checkFocus, 250);
    on('resize', reflow, { passive: true });
  }

  /** Takes the picker away. `tell` is set when the person ended it, so the extension can say so to Codoptic. */
  function end(tell) {
    for (const [type, fn, options] of listeners.splice(0)) window.removeEventListener(type, fn, options);
    clearInterval(focusTimer);
    focusTimer = null;
    if (host) host.remove();
    host = null;
    active = false;
    if (globalThis.__codopticPointer === api) delete globalThis.__codopticPointer;
    if (tell) send({ kind: 'ended' });
  }

  const api = {
    start, stop: () => end(false),
    /** The extension hides the picker while it takes a picture, so the outline is not in it. */
    hideOverlay: () => { if (host) host.style.display = 'none'; },
    showOverlay: () => { if (host && active) host.style.display = ''; },
  };
  globalThis.__codopticPointer = api;
  start();
})();
