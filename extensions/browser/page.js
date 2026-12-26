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
    if (!el || !(/^(input|textarea)$/i.test(el.tagName) || el.isContentEditable || /^(textbox|searchbox)$/.test(el.getAttribute?.('role') || ''))) return false;
    const auto = (el.getAttribute('autocomplete') || '').toLowerCase();
    // Text drawn as dots is a password whatever the page calls the field.
    if (el.type === 'password' || !/^(none)?$/.test(getComputedStyle(el).webkitTextSecurity ?? '') || /(^|\s)(cc-|one-time-code|current-password|new-password)/.test(auto)) return true;
    const words = `${el.name} ${el.id} ${el.placeholder ?? ''} ${el.getAttribute('aria-label') || ''} ${[...(el.labels || [])].map((l) => l.textContent).join(' ')}`.toLowerCase();
    return /pass(wd|word|code|phrase)|\bpwd\b|\bpsw|kennwort|passwort|mot de passe|contrase(ñ|n)a|senha|wachtwoord|密码|密碼|パスワード|비밀번호|mật khẩu|card.?(number|no\b)|\bcvv|\bcvc|(security|verification|authenticat\w+|2fa|mfa|login|sms|recovery|backup).?codes?\b|\b2fa\b|\btotp\b|secret.?(key|phrase)|seed.?phrase|private.?key|api.?key|\btoken\b|\biban\b|(routing|bank.?account).?(number|no\b)|passport|tax.?file|\btfn\b|medicare|driver.?s?.?licen[cs]e|\bssn\b|one.?time.?(code|pass)|\botp\b|\bpin\b/.test(words);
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
    if (el.hasAttribute('onclick')) return 'button';
    // Focusable and small is a home-made button. Focusable and large, or with controls inside, is a panel that scrolls.
    if (el.hasAttribute('tabindex') && el.tabIndex >= 0 && el.textContent.length < 120 && !el.querySelector('a[href],button,input,select,textarea,[tabindex]')) return 'button';
    // A plain element styled as clickable: only the outermost one counts.
    if (getComputedStyle(el).cursor === 'pointer' && (!el.parentElement || getComputedStyle(el.parentElement).cursor !== 'pointer') && clean(el.textContent) && el.textContent.length < 200) return 'button';
    return '';
  };
  const nameOf = (el) => {
    const by = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => id && el.getRootNode().getElementById?.(id)?.textContent).filter(Boolean).join(' ');
    const labels = el.labels?.length ? [...el.labels].map((l) => l.textContent).join(' ') : '';
    const own = /^(input|select|textarea)$/i.test(el.tagName) ? (/^(submit|button|reset)$/.test(el.type) ? el.value : '') : el.isContentEditable ? '' : el.innerText || el.textContent;
    const picture = el.querySelector?.('img[alt],svg title')?.getAttribute?.('alt') || el.querySelector?.('svg title')?.textContent;
    return clean(by || el.getAttribute('aria-label') || labels || own || picture || el.placeholder || el.title || el.alt || el.name || iconOf(el));
  };
  /** An icon with no words is known by the name of its drawing, such as "trash". */
  const iconOf = (el) => {
    const use = el.querySelector?.('svg use');
    const of = (use?.getAttribute('href') || use?.getAttribute('xlink:href') || '').split('#')[1] || /(?:^|\s)(?:lucide|icon|fa|bi|mdi)-([a-z][a-z-]+)/.exec(`${el.className?.baseVal ?? el.className ?? ''} ${[...(el.querySelectorAll?.('svg,i') ?? [])].map((i) => i.getAttribute('class')).join(' ')}`)?.[1];
    return of ? `${of.replace(/^(icon|i)-/, '')} icon` : '';
  };
  /** What the control belongs to: its row, card or section. The person is asked about "Delete" in "Invoice 1042". */
  const nearOf = (el) => {
    const box = el.closest('tr,li,[role=row],[role=listitem],article,dialog,[role=dialog],fieldset,section,form');
    if (!box) return '';
    const head = box.querySelector('h1,h2,h3,h4,h5,h6,legend,th');
    // Its own name is left out: "Rooibos $9.75", not "Rooibos $9.75 Order".
    const own = nameOf(el);
    const text = clean(/^(tr|li)$/i.test(box.tagName) || !head ? box.innerText : head.innerText, 90);
    return clean(own && text.endsWith(own) ? text.slice(0, -own.length) : text);
  };
  const describe = (el, role) => {
    let line = `[${refOf(el)}] ${role} "${nameOf(el)}"`;
    if (role === 'textbox' || role === 'searchbox' || role === 'combobox' || role === 'spinbutton' || role === 'slider') {
      const value = 'value' in el ? el.value : el.isContentEditable ? el.innerText : '';
      line += secret(el) ? ' (private: only the person fills this in)' : value ? ` = "${clean(value, 2_000)}"${value.length > 2_000 ? ` (${value.length} characters)` : ''}` : ' (empty)';
    }
    if (role === 'dropdown') line += ` = "${clean(el.selectedOptions[0]?.textContent)}" of: ${clean([...el.options].map((o) => clean(o.textContent, 40)).join(' | '), 1_500)}`;
    if (el.checked || el.getAttribute('aria-checked') === 'true') line += ' (on)';
    if (el.getAttribute('aria-expanded')) line += el.getAttribute('aria-expanded') === 'true' ? ' (open)' : ' (closed)';
    if (el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-current')) line += ' (current)';
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') line += ' (disabled)';
    if (el.getAttribute('aria-invalid') === 'true' || (el.matches?.(':user-invalid'))) line += ` (invalid${el.validationMessage ? `: ${clean(el.validationMessage)}` : ''})`;
    if (role === 'link') {
      if (el.target === '_blank') line += ' (opens a new tab)';
      if (el.hasAttribute('download')) line += ' (downloads a file)';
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
    const busy = [...document.querySelectorAll('[aria-busy=true],[role=progressbar]')].some(visible);
    return { lines, cut: size >= MAX_TEXT, busy };
  }

  const find = (ref) => {
    const el = refs.get(ref)?.deref();
    return el?.isConnected ? el : null;
  };
  /** A search box: Enter there finds things, where in any other field it may send them. A form that posts is no search. */
  const searches = (el) => Boolean(el && el.form?.method !== 'post' && (el.type === 'search' || el.getAttribute?.('role') === 'searchbox' || el.closest?.('[role=search],search')));
  /** Where using it leads, when the page says so: a link's address, or the form it hands in. */
  const leads = (el) => {
    const brief = (address) => {
      try {
        const to = new URL(address, document.baseURI);
        return /^https?:$/.test(to.protocol) ? `${to.host === location.host ? '' : to.host}${to.pathname}${to.search}`.slice(0, 200) : `a ${to.protocol.slice(0, -1)} address`;
      } catch { return ''; }
    };
    const link = el.closest?.('a[href]');
    if (link) return brief(link.href);
    const button = el.closest?.('button,input');
    if (!button?.form || !/^(submit|image)$/.test(button.type)) return '';
    return `${button.hasAttribute('formmethod') ? button.formMethod : button.form.method} ${brief(button.hasAttribute('formaction') ? button.formAction : button.form.getAttribute('action') || location.href)}`;
  };
  /** Arrow keys and Home or End change its value instead of moving about. */
  const turns = (el) => Boolean(el && (el.tagName === 'SELECT' || (el.tagName === 'INPUT' && /^(radio|range|number|date|time|month|week|datetime-local)$/.test(el.type)) || /^(radio|slider|spinbutton)$/.test(el.getAttribute?.('role') || '')));
  /** Pressing it hands a form in. A page's own code decides what that does, so the form's method says nothing. */
  const submits = (el) => {
    const button = el.closest?.('button,input');
    return Boolean(button?.form && /^(submit|image)$/.test(button.type) && !searches(button));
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
    let covered = hit && !within(target, hit) && !within(hit, target) ? clean(nameOf(hit) || hit.tagName.toLowerCase(), 60) : null;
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
      // Something of the outer page can lie over the frame too.
      const over = w.document.elementFromPoint(x, y);
      if (over && !within(over, frame) && !over.shadowRoot) covered ??= clean(nameOf(over) || over.tagName.toLowerCase(), 60);
    }
    return { role: roleOf(el), name: nameOf(el), secret: secret(el), disabled: Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true', near: nearOf(el), dropdown: el.tagName === 'SELECT', file: el.type === 'file', submits: submits(el), search: searches(el), leads: leads(el), covered, x, y, placed: known };
  }

  const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
  function focus(ref) {
    const el = find(ref);
    if (!el || secret(el)) return { error: el ? 'secret' : 'gone' };
    el.focus();
    if (typeof el.select === 'function') el.select();
    else if (el.isContentEditable) getSelection().selectAllChildren(el);
    // What is typed goes to whatever has focus, so it has to be this field, or the part inside it that takes text.
    let at = document.activeElement;
    while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
    if (secret(at)) return { error: 'secret' };
    for (let n = at; n; n = n.parentNode ?? n.host) if (n === el) return { ok: true };
    return { error: 'noFocus' };
  }
  function setText(ref, text) {
    const el = find(ref);
    if (!el || secret(el)) return { error: el ? 'secret' : 'gone' };
    const at = focus(ref);
    if (at.error) return at;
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
    // Many menus open on the press, not on the click that follows it.
    const box = el.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, composed: true, view: window, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, button: 0 };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...at, buttons: 1, isPrimary: true, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1, detail: 1 }));
    el.focus?.();
    el.dispatchEvent(new PointerEvent('pointerup', { ...at, isPrimary: true, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseup', { ...at, detail: 1 }));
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
    if (!el || el === document.body || /^(iframe|frame)$/i.test(el.tagName)) return { name: '', secret: false, search: false, turns: false };
    return { name: `${roleOf(el) || el.tagName.toLowerCase()} "${nameOf(el)}"`, secret: secret(el), search: searches(el), turns: turns(el) };
  }
  /** Whether typed text would land in this field, asked in the moment before it is typed. */
  function holds(ref) {
    const el = find(ref);
    let at = document.activeElement;
    while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
    if (!el || secret(el) || secret(at)) return { error: el ? 'secret' : 'gone' };
    for (let n = at; n; n = n.parentNode ?? n.host) if (n === el) return { ok: true };
    return { error: 'moved' };
  }
  function scroll(dy) {
    const at = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    let el = at;
    while (el && !(el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
    // The part in the middle may be at its end already; then the page itself is moved.
    for (const box of [el, document.scrollingElement]) {
      if (!box) continue;
      const from = box.scrollTop;
      box.scrollBy({ top: dy, behavior: 'instant' });
      if (box.scrollTop !== from) return { ok: true, moved: Math.round(box.scrollTop - from), atEnd: box.scrollTop + box.clientHeight >= box.scrollHeight - 2 };
    }
    return { ok: true, moved: 0 };
  }

  /** Where a control is now, without moving the page. */
  function where(ref) {
    const el = find(ref);
    if (!el) return { error: 'gone' };
    const box = el.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    return { x, y, inView: x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight };
  }
  /** Where the person left the cursor, so that the agent typing elsewhere does not take their next letters. */
  let kept;
  function caret(what) {
    let at = document.activeElement;
    while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
    if (what === 'keep') kept = at && at !== document.body ? new WeakRef(at) : null;
    else {
      const el = kept?.deref();
      if (el?.isConnected) { if (el !== at) el.focus({ preventScroll: true }); return { ok: true, held: true }; }
      // They had clicked away from every field, so their letters must not land in the one the agent is using.
      if (kept !== undefined) return { ok: true, nowhere: true };
    }
    return { ok: true };
  }
  /** Draws private fields as dots while a picture is taken for a model. */
  const veiled = [];
  function veil(on) {
    for (const [el, was] of veiled.splice(0)) el.style.webkitTextSecurity = was;
    if (on) for (const el of document.querySelectorAll('input,textarea,[contenteditable]')) if (secret(el)) { veiled.push([el, el.style.webkitTextSecurity]); el.style.webkitTextSecurity = 'disc'; }
    return { ok: true };
  }
  /** A file, handed over in pieces because one message to the browser is limited, then given to the field as if chosen. */
  const pieces = [];
  function give(ref, piece, name, type, first) {
    if (first) pieces.length = 0;
    const el = find(ref);
    if (!el) return { error: 'gone' };
    if (el.type !== 'file') return { error: 'notFile' };
    pieces.push(Uint8Array.from(atob(piece), (c) => c.charCodeAt(0)));
    if (!name) return { ok: true };
    const box = new DataTransfer();
    box.items.add(new File(pieces.splice(0), name, { type }));
    el.files = box.files;
    fire(el, 'input');
    fire(el, 'change');
    return { ok: true, count: el.files.length };
  }
  /** The sign-in form, by reference only. What the browser filled in is never read, only whether it did. */
  function signIn() {
    const secrets = [...document.querySelectorAll('input[type=password]')].filter(visible);
    const password = secrets.length === 1 ? secrets[0] : null;
    const scope = password?.form ?? document;
    const user = [...scope.querySelectorAll('input')].filter((el) => visible(el) && /^(text|email|tel|)$/.test(el.getAttribute('type') || '') && (!password || el.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING)).pop();
    const buttons = [...scope.querySelectorAll('button,input[type=submit],[role=button]')].filter((el) => visible(el) && !el.disabled);
    const submit = buttons.find((el) => el.type === 'submit' && el.form === password?.form) ?? buttons.find((el) => /^(sign|log) ?in|^continue|^next/i.test(nameOf(el)));
    const filled = (el) => Boolean(el && (el.matches(':autofill') || el.value));
    // A form for a new password or a new account is not a sign-in.
    const fresh = secrets.length > 1 || /new-password/.test(password?.autocomplete ?? '');
    return { user: user && refOf(user), password: password && refOf(password), submit: submit && refOf(submit), userFilled: filled(user), passwordFilled: filled(password), fresh };
  }
  /** Puts the cursor in a sign-in field. Only the sign-in step uses this; typing by the agent still refuses such fields. */
  function focusPrivate(ref) {
    const el = find(ref);
    if (!el) return { error: 'gone' };
    if (el.type !== 'password') return { error: 'notPassword' };
    el.focus();
    el.select();
    return document.activeElement === el ? { ok: true } : { error: 'noFocus' };
  }

  /** Fills one sign-in field, on this address only. Checked and filled in one step, so nothing can swap the field or take the cursor between. */
  function fillSignIn(ref, text, only) {
    const el = find(ref);
    if (!el) return { error: 'gone' };
    if (location.origin !== only || window !== top) return { error: 'moved' };
    if (el.tagName !== 'INPUT' || !visible(el)) return { error: 'changed' };
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, text);
    fire(el, 'input');
    fire(el, 'change');
    return el.value === text ? { ok: true } : { error: 'changed' };
  }

  const commands = { fillSignIn, read, locate, focus, setText, choose, click, press, focused, holds, scroll, where, caret, veil, give, signIn, focusPrivate };
  return (name, ...args) => {
    // Codoptic's own page approves the agent's actions, so the agent may never read or use it.
    if (document.querySelector('meta[name="codoptic-app"]')) return { error: 'codoptic', url: location.href };
    return { ...commands[name](...args), url: location.href, title: document.title };
  };
})();
