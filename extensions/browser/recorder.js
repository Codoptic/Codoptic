/**
 * Runs in the top frame of the one tab being recorded, in the extension's own script world. It reports a click, a choice or
 * a field change as a small object with no typed value in it, and shows a small "recording" mark on the page. It never reads
 * what is typed in a field, never keeps page text, and skips frames of other sites entirely. A private-looking step is sent as
 * a placeholder with no words in it. The background checks each report again (redact.js) before it goes to Codoptic.
 */
globalThis.__codopticRecorder ??= (() => {
  const rules = globalThis.CodopticRedact;
  const MARK = 'codoptic-recording-mark';
  /** Anything a person types into. Its words are never read: only its label is. */
  const EDITABLE = 'textarea,input:not([type=button]):not([type=submit]):not([type=reset]):not([type=image]):not([type=checkbox]):not([type=radio]),[contenteditable]:not([contenteditable="false"]),[role=textbox],[role=searchbox]';
  const send = (raw) => chrome.runtime.sendMessage({ codopticRecord: raw }).catch(() => undefined);
  /** Editable elements typed into since they were last left. Marked by the event, never by reading them. */
  const typedIn = new WeakSet();

  const hiddenOnPage = (el) => {
    for (let at = el; at; at = at.parentElement) {
      if (at.hidden || at.getAttribute?.('aria-hidden') === 'true') return true;
    }
    const style = getComputedStyle(el);
    return style.display === 'none' || style.visibility === 'hidden';
  };

  /** A control's visible name, only for a control that holds no typing: its own words, or a button's value. */
  const nameOf = (el) => {
    if (el.tagName === 'INPUT' && ['button', 'submit', 'reset'].includes(el.type)) return el.value || '';
    return (el.innerText || '').trim() || el.getAttribute('aria-label') || el.getAttribute('title') || '';
  };

  /** A field's label, from its <label>, its aria label, or its placeholder when nothing else says what it is. */
  const labelOf = (el) => {
    const labelled = el.labels && el.labels[0];
    if (labelled) return labelled.innerText.trim();
    const by = el.getAttribute('aria-labelledby');
    if (by) return by.split(/\s+/).map((id) => document.getElementById(id)?.innerText ?? '').join(' ').trim();
    return el.getAttribute('aria-label') || el.getAttribute('placeholder') || '';
  };

  const fieldFacts = (el) => ({
    type: el.type,
    hidden: hiddenOnPage(el),
    name: el.name,
    id: el.id,
    label: labelOf(el),
    placeholder: el.getAttribute('placeholder') ?? '',
    autocomplete: el.getAttribute('autocomplete') ?? '',
  });

  /** The editable element an element is, holds, or sits inside. Null when there is none. */
  const fieldWithin = (el) => {
    if (el.matches?.(EDITABLE)) return el;
    return el.closest?.(EDITABLE) ?? el.querySelector?.(EDITABLE) ?? null;
  };

  const roleOf = (el) => {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    if (el.tagName === 'A' && el.href) return 'link';
    if (el.tagName === 'BUTTON') return 'button';
    if (el.tagName === 'INPUT') {
      if (['button', 'submit', 'reset', 'image'].includes(el.type)) return 'button';
      if (el.type === 'checkbox') return 'checkbox';
      if (el.type === 'radio') return 'radio';
    }
    if (el.tagName === 'SELECT') return 'combobox';
    return '';
  };

  /** A page that may hold mail, messages, money or health details: its clicks are described more strictly. */
  const PRIVATE_PAGE = /mail|inbox|messag|chat|bank|health|medical|clinic|patient|payroll|wallet|tax/i;
  const privatePage = () => PRIVATE_PAGE.test(location.hostname + location.pathname);
  /** On such a page, a control keeps its name only when it is one of these plain words. */
  const PLAIN_WORDS = /^(save|next|continue|back|cancel|submit|close|search|add|edit|delete|update|confirm|ok|done|yes|no|apply|filter|sort|new|log in|sign in)$/i;
  const SHORT = 40;
  /** Rows, cells, items and articles: their words are never kept, only what they are and where they sit. */
  const ROW = 'li,tr,td,th,article,[role=row],[role=listitem],[role=gridcell],[role=article]';
  const CONTROL_ROLES = ['button', 'menuitem', 'tab', 'checkbox', 'radio', 'option', 'switch'];

  const positionOf = (el) => Array.from(el.parentElement?.children ?? []).filter((child) => child.tagName === el.tagName).indexOf(el) + 1;
  const rowRoleOf = (row) => {
    if (/^(TR|TD|TH)$/.test(row.tagName) || /row|gridcell/.test(row.getAttribute('role') ?? '')) return 'row';
    if (row.tagName === 'ARTICLE' || row.getAttribute('role') === 'article') return 'article';
    return 'listitem';
  };
  const NEUTRAL = { row: 'a row in a table', article: 'an article', listitem: 'an item in a list' };

  /** A control's short visible label, or a neutral description of anything else. Never a row's, a cell's or an article's words. */
  const clickOf = (el, role) => {
    const row = el.closest(ROW);
    if (row) {
      const kind = rowRoleOf(row);
      // A cell is numbered by its row, so every cell of one row reads the same.
      const unit = /^(TD|TH)$/.test(row.tagName) && row.parentElement ? row.parentElement : row;
      return { role: role || kind, name: `${NEUTRAL[kind]}, number ${positionOf(unit)}` };
    }
    const text = nameOf(el);
    const isControl = CONTROL_ROLES.includes(role) || (role === 'link' && !!el.closest('nav,[role=navigation],[role=menubar],header'));
    if (!isControl || text.length > SHORT) return { role, name: '' };
    if (privatePage() && !PLAIN_WORDS.test(text)) return { role, name: '' };
    return { role, name: text };
  };
  /** The name a non-control click gets when no control word may be kept: its role in plain words. */
  const described = (role) => `a ${role}`;

  /** 'hidden' says nothing at all; 'private' says only that a step was left out. */
  const privacyOf = (el) => rules.fieldPrivacy(fieldFacts(el));

  const onClick = (event) => {
    if (!event.isTrusted) return;
    const el = event.target instanceof Element ? event.target.closest('a,button,input,select,[role],[contenteditable],li,tr,td,th,article') : null;
    if (!el || el.id === MARK || hiddenOnPage(el)) return;
    const field = fieldWithin(el);
    if (field) {
      if (hiddenOnPage(field) || privacyOf(field) === 'hidden') return;
      if (privacyOf(field)) return send({ kind: 'skipped' });
      const role = roleOf(el);
      if (!role || role === 'textbox' || role === 'searchbox') return;
      // Only the field's label is used: its words are what the person typed, and are never read.
      return send({ kind: 'click', role, name: labelOf(field) || (field === el ? '' : labelOf(el)) });
    }
    if (privacyOf(el) === 'private') return send({ kind: 'skipped' });
    const row = el.closest(ROW);
    const role = roleOf(el) || (row ? rowRoleOf(row) : '');
    if (!role || role === 'textbox' || role === 'searchbox') return;
    const out = clickOf(el, role);
    send({ kind: 'click', role: out.role, name: out.name || described(out.role) });
  };

  const onChange = (event) => {
    if (!event.isTrusted) return;
    const el = event.target;
    if (!(el instanceof Element) || hiddenOnPage(el)) return;
    const privacy = privacyOf(el);
    if (privacy === 'hidden') return;
    if (privacy) return send({ kind: 'skipped' });
    if (el.tagName === 'SELECT') {
      const chosen = el.selectedOptions?.[0]?.innerText?.trim() ?? '';
      return send({ kind: 'choose', role: 'combobox', name: labelOf(el), choice: chosen });
    }
    if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
      return send({ kind: 'choose', role: el.type, name: labelOf(el) || nameOf(el), choice: el.checked ? 'on' : 'off' });
    }
    if ((el.tagName === 'INPUT' && !['button', 'submit', 'reset', 'image', 'checkbox', 'radio', 'range', 'color'].includes(el.type)) || el.tagName === 'TEXTAREA') {
      send({ kind: 'fill', label: labelOf(el) });
    }
  };

  /** Typing into an editable element that has no change event (a contenteditable) is noted, then reported by label when it is left. */
  const onInput = (event) => {
    if (!event.isTrusted) return;
    if (event.target instanceof Element && event.target.matches(EDITABLE) && !event.target.matches('input,textarea')) typedIn.add(event.target);
  };
  const onLeave = (event) => {
    if (!event.isTrusted) return;
    const el = event.target;
    if (!(el instanceof Element) || !typedIn.has(el)) return;
    typedIn.delete(el);
    if (hiddenOnPage(el)) return;
    const privacy = privacyOf(el);
    if (privacy === 'hidden') return;
    if (privacy) return send({ kind: 'skipped' });
    send({ kind: 'fill', label: labelOf(el) });
  };

  const showMark = () => {
    if (document.getElementById(MARK)) return;
    const mark = document.createElement('div');
    mark.id = MARK;
    mark.setAttribute('role', 'status');
    mark.textContent = 'Codoptic is recording this tab';
    Object.assign(mark.style, {
      position: 'fixed', right: '12px', bottom: '12px', zIndex: '2147483647', padding: '6px 10px',
      borderRadius: '999px', background: '#8a1c1c', color: '#fff', font: '13px system-ui, sans-serif', pointerEvents: 'none',
    });
    (document.body ?? document.documentElement).appendChild(mark);
  };

  const listeners = [['click', onClick, true], ['change', onChange, true], ['input', onInput, true], ['focusout', onLeave, true]];
  for (const [type, fn, capture] of listeners) document.addEventListener(type, fn, capture);
  showMark();

  globalThis.__codopticRecorderStop = () => {
    for (const [type, fn, capture] of listeners) document.removeEventListener(type, fn, capture);
    document.getElementById(MARK)?.remove();
    delete globalThis.__codopticRecorder;
    delete globalThis.__codopticRecorderStop;
  };
  return true;
})();
