/**
 * Runs inside a web page. Reads it as short lines of text with a reference for each control, finds a control again by its
 * reference, and, where the browser gives no real input, acts through page events. Shared by the extension and Safari.
 * It keeps no page text and sends nothing anywhere: it only returns an answer to its caller.
 */
globalThis.__codopticPage ??= (() => {
  const MAX_TEXT = 200_000;
  const refs = new Map();
  const ids = new WeakMap();
  let next = 1;

  const refOf = (el) => {
    if (!ids.has(el)) {
      ids.set(el, `e${next}`);
      refs.set(`e${next}`, new WeakRef(el));
      next += 1;
    }
    return ids.get(el);
  };
  const clean = (text, max = 160) => {
    const line = String(text ?? '').replace(/\s+/g, ' ').trim();
    return line.length > max ? `${line.slice(0, max - 1)}…` : line;
  };
  const visible = (el) => (el.checkVisibility ? el.checkVisibility({ visibilityProperty: true, opacityProperty: false }) : el.getClientRects().length > 0) && !el.closest('[aria-hidden="true"],[inert]');

  /** Passwords, one-time codes and card details. Their contents are never read, and nothing is ever typed into them. */
  const secret = (el) => {
    if (!el || !/^(input|textarea)$/i.test(el.tagName)) return false;
    const auto = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (el.type === 'password' || /(^|\s)(cc-|one-time-code|current-password|new-password)/.test(auto)) return true;
    const words = `${el.name} ${el.id} ${el.placeholder} ${el.getAttribute('aria-label') || ''} ${[...(el.labels || [])].map((l) => l.textContent).join(' ')}`.toLowerCase();
    return /pass(word|code|phrase)|card.?(number|no\b)|\bcvv\b|\bcvc\b|security.?code|\biban\b|routing.?number|\bssn\b|one.?time.?(code|pass)|\botp\b|\bpin\b/.test(words);
  };

  const ROLES = /^(button|link|checkbox|radio|switch|tab|menuitem|menuitemcheckbox|menuitemradio|option|combobox|textbox|searchbox|slider|spinbutton|treeitem)$/;
  const roleOf = (el) => {
    const given = (el.getAttribute('role') || '').split(' ')[0];
    if (ROLES.test(given)) return given;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a' && el.hasAttribute('href')) return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return 'dropdown';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') return { checkbox: 'checkbox', radio: 'radio', submit: 'button', button: 'button', reset: 'button', image: 'button', range: 'slider', file: 'file picker', hidden: '' }[el.type] ?? 'textbox';
    if (el.isContentEditable && !el.parentElement?.isContentEditable) return 'textbox';
    if (el.hasAttribute('onclick') || (el.hasAttribute('tabindex') && el.tabIndex >= 0)) return 'button';
    // A plain element styled as clickable: only the outermost one counts.
    if (getComputedStyle(el).cursor === 'pointer' && (!el.parentElement || getComputedStyle(el.parentElement).cursor !== 'pointer') && clean(el.textContent) && el.textContent.length < 200) return 'button';
    return '';
  };
  const nameOf = (el) => {
    const by = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => id && el.getRootNode().getElementById?.(id)?.textContent).filter(Boolean).join(' ');
    const labels = el.labels?.length ? [...el.labels].map((l) => l.textContent).join(' ') : '';
    const own = /^(input|select|textarea)$/i.test(el.tagName) ? (/^(submit|button|reset)$/.test(el.type) ? el.value : '') : el.isContentEditable ? '' : el.innerText || el.textContent;
    const picture = el.querySelector?.('img[alt],svg title')?.getAttribute?.('alt') || el.querySelector?.('svg title')?.textContent;
    return clean(by || el.getAttribute('aria-label') || labels || own || picture || el.placeholder || el.title || el.alt || el.name || '');
  };
  const describe = (el, role) => {
    let line = `[${refOf(el)}] ${role} "${nameOf(el)}"`;
    if (role === 'textbox' || role === 'searchbox' || role === 'combobox' || role === 'spinbutton' || role === 'slider') {
      const value = 'value' in el ? el.value : el.isContentEditable ? el.innerText : '';
      line += secret(el) ? ' (private: only the person fills this in)' : value ? ` = "${clean(value)}"` : ' (empty)';
    }
    if (role === 'dropdown') line += ` = "${clean(el.selectedOptions[0]?.textContent)}" of: ${clean([...el.options].map((o) => clean(o.textContent, 40)).join(' | '), 400)}`;
    if (el.checked || el.getAttribute('aria-checked') === 'true') line += ' (on)';
    if (el.getAttribute('aria-expanded')) line += el.getAttribute('aria-expanded') === 'true' ? ' (open)' : ' (closed)';
    if (el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-current')) line += ' (current)';
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') line += ' (disabled)';
    if (el.getAttribute('aria-invalid') === 'true' || (el.matches?.(':user-invalid'))) line += ` (invalid${el.validationMessage ? `: ${clean(el.validationMessage)}` : ''})`;
    if (role === 'link') {
      const to = el.href || '';
      if (/^https?:/.test(to)) line += ` -> ${clean(to.startsWith(location.origin) ? to.slice(location.origin.length) || '/' : to, 120)}`;
    }
    return line;
  };

  const SKIP = /^(script|style|noscript|template|head|meta|link|svg|path|option)$/i;
  function read() {
    const lines = [];
    let text = '';
    let size = 0;
    const flush = (prefix = '') => {
      const line = clean(text, 1_000);
      text = '';
      if (line && size < MAX_TEXT) {
        lines.push(prefix + line);
        size += line.length;
      }
    };
    const walk = (node) => {
      if (size >= MAX_TEXT) return;
      if (node.nodeType === Node.TEXT_NODE) {
        text += node.nodeValue;
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (SKIP.test(node.tagName)) return;
        const style = getComputedStyle(node);
        if (style.display !== 'contents' && !visible(node)) {
          // A styled file or tick box is often hidden behind its label, and still the thing to use.
          if (!(node.tagName === 'INPUT' && /^(file|checkbox|radio)$/.test(node.type) && node.labels?.length && visible(node.labels[0]))) return;
        }
        if (/^h[1-6]$/i.test(node.tagName)) {
          flush();
          text = node.innerText;
          if (!node.querySelector('a,button')) return flush(`${'#'.repeat(Number(node.tagName[1]))} `);
          text = '';
        }
        const role = roleOf(node);
        if (role) {
          flush();
          const line = describe(node, role);
          lines.push(line);
          size += line.length;
          // Controls inside a control (a card that is one big link) are listed too; its plain text is already its name.
          if (role !== 'dropdown') for (const inner of node.querySelectorAll('a[href],button,input,select,textarea,[role=button],[role=link]')) if (roleOf(inner) && visible(inner) && inner.parentElement?.closest('a[href],button,[role=button],[role=link],[onclick],[tabindex]') === node) lines.push(describe(inner, roleOf(inner)));
          return;
        }
        if (/^(iframe|frame)$/i.test(node.tagName)) {
          flush();
          lines.push(`(frame "${clean(node.title || node.name || node.src, 100)}": its contents, if readable, are listed below under "Frame")`);
          return;
        }
        if (/^(canvas|video|audio|embed|object)$/i.test(node.tagName)) {
          flush();
          lines.push(`(${node.tagName.toLowerCase()} ${clean(node.getAttribute('aria-label') || '')}: drawn, not text; use a screenshot to see it)`);
          return;
        }
        if (node.tagName === 'IMG') {
          if (node.alt) text += ` (picture: ${clean(node.alt)}) `;
          return;
        }
        if (/^(td|th)$/i.test(node.tagName) && node.previousElementSibling) text += ' | ';
        const block = /^(block|flex|grid|list-item|table|table-row|flow-root)/.test(style.display) || node.tagName === 'BR';
        if (block && !/^(td|th)$/i.test(node.tagName)) flush();
        const dialog = node.matches('dialog[open],[role=dialog],[role=alertdialog]');
        if (dialog) lines.push(`--- open dialog: ${nameOf(node).slice(0, 80)}`);
        for (const child of (node.shadowRoot ?? node).childNodes) {
          if (child.tagName === 'SLOT') for (const given of child.assignedNodes()) walk(given);
          else walk(child);
        }
        if (dialog) {
          flush();
          lines.push('--- end of dialog');
        }
        if (block && !/^(td|th)$/i.test(node.tagName)) flush();
      }
    };
    if (document.body) walk(document.body);
    flush();
    return { lines, cut: size >= MAX_TEXT };
  }

  const find = (ref) => {
    const el = refs.get(ref)?.deref();
    return el?.isConnected ? el : null;
  };
  /** What a reference points at now, and where its middle is, after bringing it into view. */
  function locate(ref) {
    const el = find(ref);
    if (!el) return { error: 'gone' };
    if (!visible(el) && !(el.labels?.length && visible(el.labels[0]))) return { error: 'hidden' };
    const target = visible(el) ? el : el.labels[0];
    target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    // A link that wraps has a box whose middle can be empty space, so the first line of it is used.
    const box = [...target.getClientRects()].find((r) => r.width > 1 && r.height > 1) ?? target.getBoundingClientRect();
    let x = box.left + box.width / 2;
    let y = box.top + box.height / 2;
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot && hit.shadowRoot.elementFromPoint(x, y) && hit.shadowRoot.elementFromPoint(x, y) !== hit) hit = hit.shadowRoot.elementFromPoint(x, y);
    const within = (outer, inner) => { for (let n = inner; n; n = n.parentNode ?? n.host) if (n === outer) return true; return false; };
    const covered = hit && !within(target, hit) && !within(hit, target) ? clean(nameOf(hit) || hit.tagName.toLowerCase(), 60) : null;
    // Where this frame sits in the window. A frame of another site cannot tell.
    let known = true;
    for (let w = window; w !== w.top; ) {
      let frame = null;
      try { frame = w.frameElement; } catch { /* another site */ }
      if (!frame) { known = false; break; }
      const at = frame.getBoundingClientRect();
      x += at.left + frame.clientLeft;
      y += at.top + frame.clientTop;
      w = w.parent;
    }
    return { role: roleOf(el), name: nameOf(el), secret: secret(el), disabled: Boolean(el.disabled), file: el.type === 'file', covered, x, y, placed: known };
  }

  const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
  function focus(ref) {
    const el = find(ref);
    if (!el || secret(el)) return { error: el ? 'secret' : 'gone' };
    el.focus();
    if (typeof el.select === 'function') el.select();
    else if (el.isContentEditable) getSelection().selectAllChildren(el);
    return { ok: el.getRootNode().activeElement === el || document.activeElement === el };
  }
  function setText(ref, text) {
    const el = find(ref);
    if (!el || secret(el)) return { error: el ? 'secret' : 'gone' };
    focus(ref);
    if (el.isContentEditable) document.execCommand('insertText', false, text);
    else {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
      fire(el, 'input');
      fire(el, 'change');
    }
    return { ok: true };
  }
  function choose(ref, wanted) {
    const el = find(ref);
    if (!el) return { error: 'gone' };
    if (el.tagName !== 'SELECT') return { error: 'notDropdown' };
    const same = (a) => clean(a).toLowerCase() === clean(wanted).toLowerCase();
    const option = [...el.options].find((o) => same(o.textContent) || same(o.value));
    if (!option) return { error: 'noOption', options: [...el.options].slice(0, 40).map((o) => clean(o.textContent, 40)) };
    el.value = option.value;
    fire(el, 'input');
    fire(el, 'change');
    return { ok: true };
  }
  function click(ref) {
    const el = find(ref);
    if (!el) return { error: 'gone' };
    el.click();
    return { ok: true };
  }
  function press(key) {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    if (secret(el)) return { error: 'secret' };
    const go = (el ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true }));
    (el ?? document.body).dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, composed: true }));
    if (go && key === 'Enter' && el?.form && el.tagName === 'INPUT') el.form.requestSubmit();
    return { ok: true };
  }
  function focused() {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    if (!el || el === document.body || /^(iframe|frame)$/i.test(el.tagName)) return { name: '', secret: false };
    return { name: `${roleOf(el) || el.tagName.toLowerCase()} "${nameOf(el)}"`, secret: secret(el) };
  }
  function scroll(dy) {
    const at = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    let el = at;
    while (el && !(el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
    (el ?? document.scrollingElement).scrollBy({ top: dy, behavior: 'instant' });
    return { ok: true };
  }

  const commands = { read, locate, focus, setText, choose, click, press, focused, scroll };
  return (name, ...args) => {
    // Codoptic's own page approves the agent's actions, so the agent may never read or use it.
    if (document.querySelector('meta[name="codoptic-app"]')) return { error: 'codoptic', url: location.href };
    return { ...commands[name](...args), url: location.href, title: document.title };
  };
})();
