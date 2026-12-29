/**
 * Runs in the top frame of the one tab being recorded, in the extension's own script world. It reports a click, a choice or
 * a field change as a small object with no typed value in it, and shows a small "recording" mark on the page. It never reads an
 * input's value, never keeps page text, and skips frames of other sites entirely. The background checks each report again
 * (redact.js) before it goes to Codoptic.
 */
globalThis.__codopticRecorder ??= (() => {
  const rules = globalThis.CodopticRedact;
  const MARK = 'codoptic-recording-mark';
  const onRecordedPage = () => !!document.getElementById(MARK);
  const send = (raw) => chrome.runtime.sendMessage({ codopticRecord: raw }).catch(() => undefined);

  const hiddenOnPage = (el) => {
    for (let at = el; at; at = at.parentElement) {
      if (at.hidden || at.getAttribute?.('aria-hidden') === 'true') return true;
    }
    const style = getComputedStyle(el);
    return style.display === 'none' || style.visibility === 'hidden';
  };

  /** A control's visible name: its own words, or a button's value. Never a field's typed value. */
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

  const onClick = (event) => {
    const el = event.target instanceof Element ? event.target.closest('a,button,input,select,[role]') : null;
    if (!el || el.id === MARK || hiddenOnPage(el)) return;
    const role = roleOf(el);
    if (!role || role === 'textbox') return;
    if (rules.fieldSkipped(fieldFacts(el)) && ['checkbox', 'radio', 'combobox'].includes(role)) return;
    send({ kind: 'click', role, name: nameOf(el) });
  };

  const onChange = (event) => {
    const el = event.target;
    if (!(el instanceof Element) || hiddenOnPage(el)) return;
    const facts = fieldFacts(el);
    if (rules.fieldSkipped(facts)) return;
    if (el.tagName === 'SELECT') {
      const chosen = el.selectedOptions?.[0]?.innerText?.trim() ?? '';
      return send({ kind: 'choose', role: 'combobox', name: facts.label, choice: chosen });
    }
    if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
      return send({ kind: 'choose', role: el.type, name: facts.label || nameOf(el), choice: el.checked ? 'on' : 'off' });
    }
    if ((el.tagName === 'INPUT' && !['button', 'submit', 'reset', 'image', 'checkbox', 'radio', 'range', 'color'].includes(el.type)) || el.tagName === 'TEXTAREA') {
      send({ kind: 'fill', label: facts.label });
    }
  };

  const showMark = () => {
    if (onRecordedPage()) return;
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

  const listeners = [['click', onClick, true], ['change', onChange, true]];
  for (const [type, fn, capture] of listeners) document.addEventListener(type, fn, capture);
  showMark();

  globalThis.__codopticRecorderStop = () => {
    for (const [type, fn, capture] of listeners) document.removeEventListener(type, fn, capture);
    document.getElementById(MARK)?.remove();
    delete globalThis.__codopticRecorderStop;
  };
  return true;
})();
