/**
 * Runs inside a web page. Reads it as short lines of text with a reference for each control, finds a control again by its
 * reference, and, where the browser gives no real input, acts through page events. Shared by the extension and Safari.
 * It keeps no page text and sends nothing anywhere: it only returns an answer to its caller.
 */
globalThis.__codopticPage ??= (() => {
  const MAX_TEXT = 1_000_000;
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

  const pointed = (el) => getComputedStyle(el).cursor === 'pointer';
  /** Stars, dots and swatches side by side in one part that looks clickable: each is a choice of its own. */
  const eachApart = (el) => el.children.length > 1 && el.children.length < 40 && [...el.children].every((child) => !child.children.length && child.textContent.trim().length < 3 && pointed(child));
  const ROLES = /^(button|link|checkbox|radio|switch|tab|menuitem|menuitemcheckbox|menuitemradio|option|combobox|textbox|searchbox|slider|spinbutton|treeitem)$/;
  const roleOf = (el) => {
    const given = (el.getAttribute('role') || '').split(' ')[0];
    if (ROLES.test(given)) return given;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a' && el.hasAttribute('href')) return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return 'dropdown';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') return { checkbox: 'checkbox', radio: 'radio', submit: 'button', button: 'button', reset: 'button', image: 'button', range: 'slider', file: 'file picker', hidden: '', date: 'date field', time: 'time field', month: 'month field', week: 'week field', 'datetime-local': 'date and time field', color: 'colour field' }[el.type] ?? 'textbox';
    if (el.isContentEditable && !el.parentElement?.isContentEditable) return 'textbox';
    if (tag === 'canvas') return 'drawing';
    if (el.hasAttribute('onclick')) return 'button';
    if (el.getAttribute('draggable') === 'true' && el.textContent.length < 300) return 'card';
    // Focusable and small is a home-made button. Focusable and large, or with controls inside, is a panel that scrolls.
    if (el.hasAttribute('tabindex') && el.tabIndex >= 0 && el.textContent.length < 120 && !el.querySelector('a[href],button,input,select,textarea,[tabindex]')) return 'button';
    // A plain element styled as clickable: only the outermost one counts.
    if (pointed(el)) {
      const outer = !el.parentElement || !pointed(el.parentElement);
      if (outer && eachApart(el)) return '';
      if (!outer && !eachApart(el.parentElement)) return '';
      if (clean(el.textContent) ? el.textContent.length < 200 : !el.children.length && el.getBoundingClientRect().width < 100) return 'button';
    }
    return '';
  };
  /** A tree or menu item that holds the items below it: only its own row is its name and its place to click. */
  const NEST = '[role=group],[role=tree],[role=menu],[role=listbox],[role=treeitem],[role=menuitem],ul,ol';
  const holdsMore = (el) => /^(treeitem|menuitem|option|listitem)$/.test(el.getAttribute('role') || '') && Boolean(el.querySelector('[role=treeitem],[role=menuitem],[role=option]'));
  const ownText = (el) => [...el.childNodes].map((node) => (node.nodeType === Node.TEXT_NODE ? node.nodeValue : node.nodeType === Node.ELEMENT_NODE && !node.matches(NEST) && !node.querySelector('[role=treeitem],[role=menuitem],[role=option]') ? node.innerText : '')).join(' ');
  const ownRow = (el) => [...el.children].find((node) => !node.matches(NEST) && !node.querySelector('[role=treeitem],[role=menuitem],[role=option]') && visible(node) && node.getClientRects().length) ?? null;
  /** A swatch has no words, only its colour. */
  const paint = (el) => { const colour = getComputedStyle(el).backgroundColor; return !colour || /^(transparent|rgba\(0, 0, 0, 0\))$/.test(colour) ? '' : `colour ${colour}`; };
  const nameOf = (el) => {
    const by = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => id && el.getRootNode().getElementById?.(id)?.textContent).filter(Boolean).join(' ');
    const labels = el.labels?.length ? [...el.labels].map((l) => l.textContent).join(' ') : '';
    const own = /^(input|select|textarea)$/i.test(el.tagName) ? (/^(submit|button|reset)$/.test(el.type) ? el.value : '') : el.isContentEditable ? '' : holdsMore(el) ? ownText(el) : el.innerText || el.textContent;
    const picture = el.querySelector?.('img[alt],svg title')?.getAttribute?.('alt') || el.querySelector?.('svg title')?.textContent;
    const named = clean(by || el.getAttribute('aria-label') || labels || own || picture || el.placeholder || el.title || el.alt || el.name || el.querySelector?.(':scope > title')?.textContent || iconOf(el));
    const row = el.parentElement;
    if (named.length < 3 && row && !el.id && eachApart(row)) return `${named || paint(el)} (${[...row.children].indexOf(el) + 1} of ${row.children.length})`;
    return named || (el.children?.length ? '' : paint(el));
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
  /** What each reference was called when it was last read out. */
  const called = new Map();
  /** Which reference stood for a control of this kind, name and row in the last read. Null when there was more than one. */
  let known = new Map();
  let reading = new Map();
  const rowOf = (el) => clean(el.closest('tr,li,[role=row],[role=listitem],article,[role=dialog],fieldset,section,form')?.textContent, 120);
  /** Many pages draw a list afresh after every click. The same button in the same row keeps its reference. */
  const keep = (el, role, name) => {
    const key = `${role}|${name}|${rowOf(el)}`;
    const old = ids.has(el) ? null : known.get(key);
    if (old && !refs.get(old)?.deref()?.isConnected && !reading.has(key)) { ids.set(el, old); refs.set(old, new WeakRef(el)); }
    reading.set(key, reading.has(key) ? null : refOf(el));
  };
  /** Which words of a formatted text are bold and the like: nothing else tells that a step such as Bold took effect. */
  const styled = (el) => {
    const found = { bold: [], italic: [], underlined: [], 'struck out': [] };
    const base = getComputedStyle(el);
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let i = 0; i < 600 && walker.nextNode(); i += 1) {
      const words = clean(walker.currentNode.nodeValue, 60);
      if (!words) continue;
      const style = getComputedStyle(walker.currentNode.parentElement);
      if (Number(style.fontWeight) >= 600 && Number(base.fontWeight) < 600) found.bold.push(words);
      if (style.fontStyle === 'italic' && base.fontStyle !== 'italic') found.italic.push(words);
      for (let up = walker.currentNode.parentElement; up && up !== el; up = up.parentElement) {
        const line = getComputedStyle(up).textDecorationLine;
        if (line.includes('underline') && up.tagName !== 'A') { found.underlined.push(words); break; }
        if (line.includes('line-through')) { found['struck out'].push(words); break; }
      }
    }
    return Object.entries(found).filter(([, list]) => list.length).map(([kind, list]) => ` (${kind}: ${list.slice(0, 8).map((words) => `"${words}"`).join(', ')}${list.length > 8 ? ', …' : ''})`).join('');
  };
  const describe = (el, role) => {
    const name = nameOf(el);
    keep(el, role, name);
    called.set(refOf(el), [role, name, rowOf(el)]);
    let line = `[${refOf(el)}] ${role} "${name}"`;
    if (role === 'textbox' || role === 'searchbox' || role === 'combobox' || role === 'spinbutton' || role === 'slider' || / field$/.test(role)) {
      const value = 'value' in el ? String(el.value) : el.isContentEditable ? el.innerText : el.getAttribute('aria-valuetext') || el.getAttribute('aria-valuenow') || '';
      line += secret(el) ? ' (private: only the person fills this in)' : value ? ` = "${clean(value, 2_000)}"${value.length > 2_000 ? ` (${value.length} characters)` : ''}` : ' (empty)';
    }
    if (role === 'dropdown') line += ` = "${clean(el.selectedOptions[0]?.textContent)}" of: ${clean([...el.options].map((o) => clean(o.textContent, 40)).join(' | '), 1_500)}`;
    if (el.checked || el.getAttribute('aria-checked') === 'true') line += ' (on)';
    if (el.getAttribute('aria-expanded')) line += el.getAttribute('aria-expanded') === 'true' ? ' (open)' : ' (closed)';
    if (el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-current')) line += ' (current)';
    if (role === 'slider') line += ` (from ${el.min || el.getAttribute('aria-valuemin') || 0} to ${el.max || el.getAttribute('aria-valuemax') || 100}: type sets it)`;
    if (el.isContentEditable) line += styled(el) + ' (formatted text; typing replaces all of it. For bold and the like: action select with text = the words, then click the button)';
    if (WRITES[el.type]) line += ` (type it as ${WRITES[el.type]})`;
    if (el.readOnly || el.getAttribute('aria-readonly') === 'true') line += ' (cannot be typed into: click it to choose)';
    if (role === 'file picker' && !visible(el) && !(el.labels?.length && visible(el.labels[0]))) line += ' (hidden: use upload with path, not a click)';
    if (role === 'drawing') line += ` (${Math.round(el.getBoundingClientRect().width)} x ${Math.round(el.getBoundingClientRect().height)}: drawn, not text; a screenshot shows it, and click takes x and y)`;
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

  /** How the browser wants these written, whatever way round the page shows them. */
  const WRITES = { date: '2027-03-31', time: '14:30', month: '2027-03', week: '2027-W09', 'datetime-local': '2027-03-31T14:30', color: '#ff8800' };

  /** Words by themselves that say a thing is not done yet. A page may take it back after them, so they are waited out. */
  const WAITING = /^(loading|updating|calculating|saving|sending|searching|please wait|processing|submitting|uploading)( [\w ]{1,30})?\s*(…|\.{2,3})?$/i;
  const SKIP = /^(script|style|noscript|template|head|meta|link|svg|path|option)$/i;
  function read() {
    watch();
    reading = new Map();
    for (const [ref, el] of refs) if (!el.deref()) { refs.delete(ref); if (called.size > 5_000) called.delete(ref); }
    const lines = [];
    let text = '';
    let size = 0;
    let waiting = false;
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
        const words = node.nodeValue.trim();
        if (words.length < 45 && WAITING.test(words) && (words.split(/\s+/).length < 3 || /(…|\.{2,3})$/.test(words))) waiting = true;
        text += node.nodeValue;
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (/^svg$/i.test(node.tagName)) {
          // Seat maps and charts: only what can be used in them.
          let count = 0;
          for (const part of node.querySelectorAll('[role],[onclick],[tabindex],a,g,rect,circle,path,polygon')) {
            if (count >= 300 || !visible(part) || !(ROLES.test(part.getAttribute('role') || '') || part.hasAttribute('onclick') || part.hasAttribute('tabindex') || (pointed(part) && !pointed(part.parentElement)))) continue;
            if (!count) flush();
            lines.push(describe(part, roleOf(part) || 'button'));
            count += 1;
          }
          return;
        }
        if (SKIP.test(node.tagName)) return;
        const style = getComputedStyle(node);
        if (style.display !== 'contents' && !visible(node)) {
          // A styled file or tick box is often hidden behind its label, and still the thing to use.
          const file = node.tagName === 'INPUT' && node.type === 'file' && !node.disabled && node.parentElement && visible(node.parentElement);
          if (!file && !(node.tagName === 'INPUT' && /^(checkbox|radio)$/.test(node.type) && node.labels?.length && visible(node.labels[0]))) return;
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
          if (holdsMore(node)) { for (const child of node.children) if (child.matches(NEST) || child.querySelector('[role=treeitem],[role=menuitem],[role=option]')) walk(child); flush(); return; }
          // Controls inside a control (a card that is one big link) are listed too; its plain text is already its name.
          if (role !== 'dropdown') for (const inner of node.querySelectorAll('a[href],button,input,select,textarea,[role=button],[role=link]')) if (roleOf(inner) && visible(inner) && inner.parentElement?.closest('a[href],button,[role=button],[role=link],[onclick],[tabindex]') === node) lines.push(describe(inner, roleOf(inner)));
          return;
        }
        if (/^(iframe|frame)$/i.test(node.tagName)) {
          flush();
          lines.push(`(frame "${clean(node.title || node.name || node.src, 100)}": its contents, if readable, are listed below under "Frame")`);
          return;
        }
        if (/^(video|audio|embed|object)$/i.test(node.tagName)) {
          flush();
          lines.push(`(${node.tagName.toLowerCase()} ${clean(node.getAttribute('aria-label') || '')}: drawn, not text; use a screenshot to see it)`);
          return;
        }
        if (node.tagName === 'IMG') {
          if (node.alt) text += ` (picture: ${clean(node.alt)}) `;
          return;
        }
        if (/^(td|th)$/i.test(node.tagName) && node.previousElementSibling) text += ' | ';
        // Set apart on the screen, so set apart here.
        if (text && !/\s$/.test(text) && parseFloat(style.marginLeft) + parseFloat(style.paddingLeft) >= 4) text += ' ';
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
    known = reading;
    // Words that say it is not done yet, standing alone or at the end of a short line.
    const busy = [...document.querySelectorAll('[aria-busy=true],[role=progressbar]')].some(visible) || waiting || lines.some((line) => line.length < 60 && /\b(loading|updating|calculating|saving|searching|please wait|processing|checking)\s*(…|\.{2,3})?$/i.test(line) && !line.startsWith('['));
    return { lines, cut: size >= MAX_TEXT, busy, check: personCheck().check, stillMs: Math.round(performance.now() - changedAt), looks };
  }

  /** Checks that ask whether a person is there. The agent never uses one: it is found only so that the person can be asked. */
  const CHECKS = [[/(google\.com|recaptcha\.net)\/recaptcha\//, 'reCAPTCHA'], [/hcaptcha\.com\//, 'hCaptcha'], [/challenges\.cloudflare\.com\//, 'Cloudflare check'], [/(arkoselabs|funcaptcha)\.com\//, 'Arkose check'], [/(geetest|friendlycaptcha|captcha-delivery|awswaf|px-cloud|mtcaptcha)\.(com|net|eu)\//, 'CAPTCHA']];
  /** The check at a point of this page, if there is one: a click on what surrounds it would land in it all the same. */
  const checkAt = (hit) => Boolean(hit && ((/^iframe$/i.test(hit.tagName) && CHECKS.some(([at]) => at.test(hit.src))) || hit.closest?.('.cf-turnstile,.g-recaptcha,.h-captcha')));
  const inCheck = window !== top && CHECKS.some(([at]) => at.test(location.href));
  /** Which check the page shows, unless it is passed already, and whether a private field is there. Only yes or no: no value is read out. */
  function personCheck() {
    const passed = [...document.querySelectorAll('[name="g-recaptcha-response"],[name="h-captcha-response"],[name="cf-turnstile-response"]')].some((el) => el.value);
    const shown = (el) => { const box = el.getBoundingClientRect(); return visible(el) && box.width > 60 && box.height > 40 && !el.closest('.grecaptcha-badge'); };
    let check;
    if (!passed) {
      for (const frame of document.querySelectorAll('iframe')) if (!check && shown(frame)) check = CHECKS.find(([at]) => at.test(frame.src))?.[1];
      // Cloudflare draws its own out of a page's sight, so its box or its waiting page is what can be seen.
      if (!check && ([...document.querySelectorAll('.cf-turnstile')].some(shown) || (/^just a moment/i.test(document.title) && document.querySelector('script[src*="/cdn-cgi/challenge-platform/"]')))) check = 'Cloudflare check';
    }
    return { ok: true, check, secrets: [...document.querySelectorAll('input')].some((el) => visible(el) && secret(el)) };
  }

  /** When the page last changed, so a reading is not taken for final while more is still arriving. */
  let changedAt = performance.now();
  /** How often the look of something changed: its colour or picture, not its words. */
  let looks = 0;
  let watcher;
  const watch = () => {
    if (watcher || !document.documentElement) return;
    watcher = new MutationObserver((list) => { changedAt = performance.now(); if (list.some((one) => one.type === 'attributes' && /^(class|style|src|fill|aria-pressed|data-.*)$/.test(one.attributeName))) looks += 1; });
    watcher.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
  };

  /** The smallest visible part with exactly these words, for what the page gives no control for: a menu that opens on pointing, a column to drop on. */
  function byText(words) {
    const wanted = clean(words).toLowerCase();
    const hits = [];
    const walk = (root) => {
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) walk(el.shadowRoot);
        if (SKIP.test(el.tagName) || clean(el.innerText ?? '').toLowerCase() !== wanted || !visible(el)) continue;
        if (hits.at(-1)?.contains(el)) hits.pop();
        hits.push(el);
      }
    };
    if (wanted) walk(document);
    return hits;
  }
  const find = (ref) => {
    if (ref.startsWith('text=')) { const hits = byText(ref.slice(5)); return hits.length === 1 ? hits[0] : null; }
    const el = refs.get(ref)?.deref();
    if (el?.isConnected) return el;
    // Many pages draw a list anew while it moves. The one control with the same kind and name is the same one to the person.
    const [role, name, row] = called.get(ref) ?? [];
    if (!name) return null;
    let same = [];
    const walk = (root) => { for (const node of root.querySelectorAll('*')) { if (node.shadowRoot) walk(node.shadowRoot); if (same.length < 40 && !SKIP.test(node.tagName) && roleOf(node) === role && nameOf(node) === name && visible(node)) same.push(node); } };
    walk(document);
    if (same.length > 1 && same.length < 40 && row) same = same.filter((node) => rowOf(node) === row);
    if (same.length !== 1) return null;
    ids.set(same[0], ref);
    refs.set(ref, new WeakRef(same[0]));
    return same[0];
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
  function locate(ref, spot) {
    const el = find(ref);
    if (!el) return { error: ref.startsWith('text=') && byText(ref.slice(5)).length ? 'many' : 'gone' };
    let target = visible(el) ? el : el.labels?.length && visible(el.labels[0]) ? el.labels[0] : null;
    if (!target && el.type === 'file' && el.parentElement && visible(el.parentElement)) target = el.parentElement;
    if (!target) return { error: 'hidden' };
    if (holdsMore(target)) target = ownRow(target) ?? target;
    target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    // A link that wraps has a box whose middle can be empty space, so the first line of it is used.
    const box = (spot ? null : [...target.getClientRects()].find((r) => r.width > 1 && r.height > 1)) ?? target.getBoundingClientRect();
    let x = box.left + box.width * (spot ? spot.x / 100 : 0.5);
    let y = box.top + box.height * (spot ? spot.y / 100 : 0.5);
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot && hit.shadowRoot.elementFromPoint(x, y) && hit.shadowRoot.elementFromPoint(x, y) !== hit) hit = hit.shadowRoot.elementFromPoint(x, y);
    if (checkAt(hit)) return { error: 'check' };
    const within = (outer, inner) => { for (let n = inner; n; n = n.parentNode ?? n.host) if (n === outer) return true; return false; };
    // Another page inside the target is not the target: what lies there is that page's own.
    const foreign = hit && hit !== target && /^i?frame$/i.test(hit.tagName);
    let covered = hit && (foreign || (!within(target, hit) && !within(hit, target))) ? clean(nameOf(hit) || hit.tagName.toLowerCase(), 60) : null;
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
    return { typeless: /^(button|a|summary)$/i.test(el.tagName) || (el.tagName === 'INPUT' && /^(button|submit|reset|checkbox|radio|image)$/.test(el.type)) || undefined, role: roleOf(el), name: nameOf(el), secret: secret(el), disabled: Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true', near: nearOf(el), dropdown: el.tagName === 'SELECT', file: el.type === 'file', readOnly: el.type === 'file' || !('readOnly' in el) ? undefined : el.readOnly, writes: WRITES[el.type] ? el.type : el.type === 'range' ? 'range' : undefined, suggests: suggests(el), drags: Boolean(el.closest('[draggable=true]')), on: /^(checkbox|radio|switch)$/.test(roleOf(el)) ? Boolean(el.checked) || el.getAttribute('aria-checked') === 'true' : undefined, submits: submits(el), search: searches(el), leads: leads(el), covered, x, y, placed: known };
  }

  /** A field that offers choices as one types; they often come a moment later. */
  const suggests = (el) => el.tagName === 'INPUT' && Boolean(el.getAttribute('role') === 'combobox' || /list|both/.test(el.getAttribute('aria-autocomplete') || '') || el.getAttribute('aria-controls') || el.getAttribute('aria-haspopup') === 'listbox' || el.autocomplete === 'off');
  /**
   * Where a frame of another site sits: neither side can see it, but the outer page knows which frame a message came from.
   * The message holds a number used once and nothing else.
   */
  const calls = new Map();
  addEventListener('message', (event) => {
    const once = event.data?.codopticFrame;
    if (typeof once !== 'string' || calls.has(once)) return;
    let from = event.source;
    try { while (from && from !== from.parent && from.parent !== window) from = from.parent; } catch { return; }
    calls.set(once, from);
    if (calls.size > 20) calls.delete(calls.keys().next().value);
  }, true);
  function callOut(once) {
    let w = window;
    while (w !== w.top) { let frame = null; try { frame = w.frameElement; } catch { /* another site */ } if (!frame) break; w = w.parent; }
    if (w !== w.top) w.parent.postMessage({ codopticFrame: once }, '*');
    return { ok: true };
  }
  /** The point (x, y) of the frame that called, in this page's own measure, and whether something of this page lies over it. */
  function placeOf(once, x, y) {
    const from = calls.get(once);
    const frame = from && [...document.querySelectorAll('iframe,frame')].find((el) => el.contentWindow === from);
    if (!frame) return { none: true };
    const at = () => { const box = frame.getBoundingClientRect(); return { x: box.left + frame.clientLeft + x, y: box.top + frame.clientTop + y }; };
    let point = at();
    if (point.x < 0 || point.y < 0 || point.x > innerWidth || point.y > innerHeight) { frame.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); point = at(); }
    if (point.x < 0 || point.y < 0 || point.x > innerWidth || point.y > innerHeight) return { error: 'hidden' };
    const over = document.elementFromPoint(point.x, point.y);
    let covered = over && over !== frame && !over.shadowRoot ? clean(nameOf(over) || over.tagName.toLowerCase(), 60) : null;
    // This page can itself be in a frame of the same site.
    for (let w = window; w !== w.top; ) {
      let outer = null;
      try { outer = w.frameElement; } catch { /* another site */ }
      if (!outer) return { ...point, covered, placed: false };
      const box = outer.getBoundingClientRect();
      point = { x: point.x + box.left + outer.clientLeft, y: point.y + box.top + outer.clientTop };
      w = w.parent;
      const above = w.document.elementFromPoint(point.x, point.y);
      if (above && above !== outer && !above.shadowRoot) covered ??= clean(nameOf(above) || above.tagName.toLowerCase(), 60);
    }
    return { ...point, covered, placed: true };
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
  /** Marks words in a text field or formatted text, as a person drags over them. */
  function mark(ref, words) {
    const el = find(ref);
    if (!el || secret(el)) return { error: el ? 'secret' : 'gone' };
    el.focus();
    if (typeof el.setSelectionRange === 'function') {
      const at = el.value.indexOf(words);
      if (at < 0) return { error: 'noWords' };
      try { el.setSelectionRange(at, at + words.length); } catch { return { error: 'notField' }; }
      return { ok: true };
    }
    if (!el.isContentEditable) return { error: 'notField' };
    const nodes = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let text = '';
    while (walker.nextNode()) { nodes.push([text.length, walker.currentNode]); text += walker.currentNode.nodeValue; }
    const at = text.indexOf(words);
    if (at < 0) return { error: 'noWords' };
    const place = (offset, end) => { const [from, node] = nodes.findLast(([start]) => (end ? start < offset : start <= offset)); return [node, offset - from]; };
    const range = document.createRange();
    range.setStart(...place(at, false));
    range.setEnd(...place(at + words.length, true));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    return { ok: true };
  }
  /** Where to take hold of a slider the page drew itself, and where to let go for this value. */
  function track(ref, wanted) {
    const el = find(ref);
    if (!el) return { error: 'gone' };
    const num = (name, other) => { const got = parseFloat(el.getAttribute(name)); return Number.isFinite(got) ? got : other; };
    const [min, max] = [num('aria-valuemin', 0), num('aria-valuemax', 100)];
    if (!(wanted >= min && wanted <= max)) return { error: 'badValue', want: `a number from ${min} to ${max}` };
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const down = el.getAttribute('aria-orientation') === 'vertical';
    const own = el.getBoundingClientRect();
    // The role is often on the knob alone; what it runs along is around it.
    let rail = el;
    for (let up = el.parentElement, i = 0; i < 3 && up && (down ? rail.getBoundingClientRect().height : rail.getBoundingClientRect().width) < 60; up = up.parentElement, i += 1) rail = up;
    const box = rail.getBoundingClientRect();
    const share = (value) => (value - min) / (max - min);
    const at = (value) => (down ? { x: box.left + box.width / 2, y: box.bottom - 1 - (box.height - 2) * share(value) } : { x: box.left + 1 + (box.width - 2) * share(value), y: box.top + box.height / 2 });
    const now = num('aria-valuenow', min);
    return { ok: true, from: rail === el ? at(now) : { x: own.left + own.width / 2, y: own.top + own.height / 2 }, to: at(wanted), now, top: window === window.top };
  }
  /** Date, time, colour and slider fields: the browser takes only its own way of writing them, and drops anything else. */
  function setValue(ref, text) {
    const el = find(ref);
    if (!el) return { error: 'gone' };
    if (secret(el)) return { error: 'secret' };
    if (el.disabled || el.readOnly) return { error: 'readOnly' };
    const was = el.value;
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, text);
    if (text && (!el.value || (el.type === 'range' && Number(el.value) !== Number(text)))) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, was);
      return { error: 'badValue', want: WRITES[el.type] ?? `a number from ${el.min || 0} to ${el.max || 100}${el.step ? ` in steps of ${el.step}` : ''}` };
    }
    fire(el, 'input');
    fire(el, 'change');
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
    // The keyboard reaches a check as well as the pointer does, and neither is the agent's to use there.
    if (inCheck && document.hasFocus() && document.activeElement && document.activeElement !== document.body) return { name: 'a check for a person', secret: true, search: false, turns: false };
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
  const scrollIn = (ref, by, sideways) => scroll(by, sideways, ref);
  /** What a reference scrolled. A list that draws only what shows takes the control itself away after one screen. */
  const scrolled = new Map();
  function scroll(by, sideways, ref) {
    const again = ref && scrolled.get(ref)?.deref();
    let el = ref ? find(ref) ?? (again?.isConnected ? again : null) : document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    if (ref && !el) return { error: 'gone' };
    if (!ref) while (el?.shadowRoot?.elementFromPoint(innerWidth / 2, innerHeight / 2) && el.shadowRoot.elementFromPoint(innerWidth / 2, innerHeight / 2) !== el) el = el.shadowRoot.elementFromPoint(innerWidth / 2, innerHeight / 2);
    const [size, room, side] = sideways ? ['scrollWidth', 'clientWidth', 'scrollLeft'] : ['scrollHeight', 'clientHeight', 'scrollTop'];
    const scrolls = (n) => n[size] > n[room] + 4 && /auto|scroll/.test(getComputedStyle(n)[sideways ? 'overflowX' : 'overflowY']);
    while (el && !scrolls(el)) el = el.parentElement ?? el.getRootNode().host ?? null;
    if (ref && el) scrolled.set(ref, new WeakRef(el));
    // Nothing in the middle scrolls: the largest part on screen that does is what a person would reach for.
    if (!el && !ref) {
      let best = 0;
      const seek = (root) => { for (const n of root.querySelectorAll('*')) { if (n.shadowRoot) seek(n.shadowRoot); const box = n[size] > n[room] + 4 ? n.getBoundingClientRect() : null; if (box && box.width * box.height > best && box.bottom > 0 && box.top < innerHeight && n !== document.scrollingElement && scrolls(n) && visible(n)) { best = box.width * box.height; el = n; } } };
      if (document.scrollingElement[size] <= document.scrollingElement[room] + 4) seek(document);
    }
    // The part in the middle may be at its end already; then the page itself is moved.
    for (const box of [el, document.scrollingElement]) {
      if (!box) continue;
      const from = box[side];
      // A screen at a time leaves a little of the last one in view: a list that draws only what shows would skip lines otherwise.
      box.scrollBy({ [sideways ? 'left' : 'top']: by === 'screen' ? Math.max(60, box[room] * 0.8) : by, behavior: 'instant' });
      if (box[side] !== from) return { ok: true, moved: Math.round(box[side] - from), atEnd: box[side] + box[room] >= box[size] - 2 };
    }
    return { ok: true, moved: 0 };
  }

  /** Where a control is now, without moving the page. */
  function where(ref, spot) {
    const el = find(ref);
    if (!el) return { error: 'gone' };
    const box = el.getBoundingClientRect();
    const x = box.left + box.width * (spot ? spot.x / 100 : 0.5);
    const y = box.top + box.height * (spot ? spot.y / 100 : 0.5);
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

  /** A small text file the page just gave the person, read again from the page's own address, so the agent can use what is in it. */
  async function fileText(address, most) {
    try {
      const got = await fetch(address, { credentials: 'include' });
      const kind = got.headers.get('content-type') || '';
      if (!got.ok || !(/^text\/|json|csv|xml|yaml/.test(kind) || (!kind && /^(blob|data):/.test(address)))) return { ok: true };
      const text = await got.text();
      return /\u0000/.test(text) ? { ok: true } : { ok: true, text: text.slice(0, most), length: text.length };
    } catch { return { ok: true }; }
  }
  /** Where the real pointer last was in this frame, by its own measure. It shows that a place worked out from outside is the right one. */
  let pointer = null;
  let listening = false;
  function pointerAt(start) {
    if (start) {
      pointer = null;
      if (!listening) addEventListener('mousemove', (event) => { if (event.isTrusted) pointer = { x: event.clientX, y: event.clientY }; }, true);
      listening = true;
    }
    return { ok: true, at: pointer };
  }
  const commands = { mark, track, pointerAt, scrollIn, fileText, callOut, placeOf, setValue, personCheck, fillSignIn, read, locate, focus, setText, choose, click, press, focused, holds, scroll, where, caret, veil, give, signIn, focusPrivate };
  return (name, ...args) => {
    // Codoptic's own page approves the agent's actions, so the agent may never read or use it.
    if (document.querySelector('meta[name="codoptic-app"]')) return { error: 'codoptic', url: location.href };
    if (inCheck && !/^(read|personCheck|caret|veil|focused)$/.test(name)) return { error: 'check', url: location.href };
    const got = commands[name](...args);
    const whole = (answer) => ({ ...answer, url: location.href, title: document.title });
    return got instanceof Promise ? got.then(whole) : whole(got);
  };
})();
