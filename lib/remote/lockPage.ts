/**
 * What a phone sees before it is unlocked, and the few files that must load without a session. None of it names a project,
 * a run or a phone: anyone on the internet can open this page.
 */

export const MANIFEST = JSON.stringify({
  name: 'Codoptic', short_name: 'Codoptic', description: 'Follow and steer the agents on your Mac.',
  id: '/', start_url: '/phone', scope: '/', display: 'standalone', background_color: '#ffffff', theme_color: '#ffffff',
  icons: [{ src: '/icon.png', sizes: 'any', type: 'image/png', purpose: 'any' }],
});

/** Shows a notification and opens the run it is about. It keeps no copy of any page or answer on the phone. */
export const SERVICE_WORKER = `
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('push', (event) => {
  let note = {};
  try { note = event.data ? event.data.json() : {}; } catch { note = {}; }
  // Answer buttons: each token is single-use and lasts minutes. Tokens stay in the notification's data, which is never shown.
  const buttons = Array.isArray(note.actions) ? note.actions.slice(0, 2) : [];
  const answers = Object.fromEntries(buttons.map((button) => [String(button.action), String(button.token)]));
  event.waitUntil(self.registration.showNotification(String(note.title || 'Codoptic'), {
    body: String(note.body || 'Open Codoptic to see what changed.'),
    tag: String(note.tag || 'codoptic'), renotify: true, icon: '/icon.png', badge: '/icon.png',
    actions: buttons.map((button) => ({ action: String(button.action), title: String(button.title).slice(0, 24) })),
    data: { path: String(note.path || '/phone'), answers },
  }));
});
// A button answers in the background and then says what happened. Without a button (or where the browser shows none, as on iPhone) the tap opens the run.
async function answerFromButton(action, token, tag, path) {
  let said;
  try {
    const answer = await fetch('/api/remote/answer', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
    const value = await answer.json().catch(() => ({}));
    said = value.said || 'That did not work. Open Codoptic to answer.';
  } catch {
    said = 'No connection, so nothing was changed. Open Codoptic to answer.';
  }
  await self.registration.showNotification('Codoptic', { body: said, tag, renotify: false, icon: '/icon.png', badge: '/icon.png', data: { path } });
}
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  if (event.action && data.answers && data.answers[event.action]) {
    event.waitUntil(answerFromButton(event.action, data.answers[event.action], event.notification.tag, data.path));
    return;
  }
  const url = new URL(data.path || '/phone', self.location.origin);
  if (url.origin !== self.location.origin) return;
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // A phone page already open changes its place itself, so what is typed in it is kept.
    for (const client of open) {
      if (new URL(client.url).pathname !== '/phone') continue;
      await client.focus();
      return client.postMessage({ type: 'open', path: url.pathname + url.search });
    }
    for (const client of open) {
      try { await client.navigate(url.href); return await client.focus(); } catch { /* the next one, or a new window */ }
    }
    return self.clients.openWindow(url.href);
  })());
});
`;

export const LOCK_CSS = `
:root { color-scheme: light dark; --page: #ffffff; --text: #16202e; --soft: #55617a; --accent: #1f5fd6; --on-accent: #ffffff; --bad: #ba2418; --line: #d8deea; }
@media (prefers-color-scheme: dark) { :root { --page: #10151f; --text: #eef2fa; --soft: #a9b4c9; --accent: #7aa7ff; --on-accent: #0b1220; --bad: #ff9a8f; --line: #2c3648; } }
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; min-height: 100dvh; display: flex; flex-direction: column; background: var(--page); color: var(--text); font: 1rem/1.5 system-ui, -apple-system, sans-serif;
  padding: max(2rem, env(safe-area-inset-top)) max(1.5rem, env(safe-area-inset-right)) max(1.5rem, env(safe-area-inset-bottom)) max(1.5rem, env(safe-area-inset-left)); }
main { flex: 1; display: flex; flex-direction: column; width: 100%; max-width: 26rem; margin: 0 auto; }
.words { flex: 1; display: flex; flex-direction: column; justify-content: center; }
img { width: 3.5rem; height: 3.5rem; border-radius: .875rem; }
h1 { margin: 1.25rem 0 .5rem; font-size: 1.625rem; line-height: 1.2; letter-spacing: -.01em; }
p { margin: 0; color: var(--soft); }
#said { min-height: 3rem; margin: 1rem 0; color: var(--bad); }
label { display: block; margin: 1.5rem 0 .375rem; font-weight: 600; }
input { width: 100%; min-height: 3rem; padding: .625rem .875rem; font: inherit; color: inherit; background: transparent; border: 1px solid var(--line); border-radius: .75rem; }
button { width: 100%; min-height: 3.25rem; font: inherit; font-weight: 600; color: var(--on-accent); background: var(--accent); border: 0; border-radius: .875rem; cursor: pointer; }
button:disabled { opacity: .6; cursor: default; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
`;

export const LOCK_JS = `
(() => {
  const button = document.getElementById('go');
  const said = document.getElementById('said');
  const name = document.getElementById('name');
  const pairing = document.body.dataset.pairing === 'yes';
  // The code is in the part of the link that browsers never send, and leaves the address bar at once.
  const code = pairing ? location.hash.slice(1) : '';
  if (pairing) history.replaceState(null, '', '/pair');
  const label = button.textContent;
  const say = (text) => { said.textContent = text; };
  const post = async (path, body) => {
    const answer = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const value = await answer.json().catch(() => ({}));
    if (!answer.ok) throw new Error((value.error && value.error.message) || 'Your Mac did not answer. Try again in a moment.');
    return value;
  };
  const passkeys = window.SimpleWebAuthnBrowser;
  const explain = (error) => {
    if (error && error.name === 'NotAllowedError') return 'That was cancelled or timed out. Try again.';
    if (error && error.name === 'InvalidStateError') return 'This phone is already paired. Open the address without the pairing link and unlock it.';
    if (error instanceof TypeError) return 'No connection. Check your signal and try again.';
    return (error && error.message) || 'That did not work. Try again.';
  };
  if (name) name.value = /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : /Android/.test(navigator.userAgent) ? 'Android phone' : 'Phone';
  // A link opened from an email or a notification arrives without the session. If the phone is unlocked, go straight on.
  if (!pairing) fetch('/auth/me').then((answer) => answer.json()).then((me) => { if (me.unlocked) location.replace(location.pathname + location.search); }).catch(() => {});
  if (!passkeys || !passkeys.browserSupportsWebAuthn()) { button.disabled = true; say('This browser has no passkeys. Open the link in Safari or Chrome.'); return; }
  if (pairing && !code) { button.disabled = true; say('This link is not complete. Open the whole link, or make a new one in Codoptic on your Mac.'); return; }
  button.addEventListener('click', async () => {
    button.disabled = true; button.textContent = 'Waiting for your phone…'; say('');
    try {
      if (pairing) {
        const { challengeId, options } = await post('/auth/pair/options', { code });
        const response = await passkeys.startRegistration({ optionsJSON: options });
        await post('/auth/pair/verify', { code, challengeId, name: name.value, response });
        location.replace('/phone');
      } else {
        const { challengeId, options } = await post('/auth/options', {});
        const response = await passkeys.startAuthentication({ optionsJSON: options });
        await post('/auth/verify', { challengeId, response });
        location.replace(location.pathname + location.search);
      }
    } catch (error) { say(explain(error)); button.disabled = false; button.textContent = label; }
  });
})();
`;

export function lockPage(pairing: boolean): string {
  const [title, words, button] = pairing
    ? ['Pair this phone', 'Your phone will save a passkey for Codoptic. After that, Face ID, your fingerprint or your screen lock opens it. The link works once.', 'Pair with a passkey']
    : ['Codoptic is locked', 'Unlock it to follow and steer the agents on your Mac.', 'Unlock'];
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${title}</title>
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#10151f">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Codoptic">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="stylesheet" href="/auth/lock.css">
</head>
<body data-pairing="${pairing ? 'yes' : 'no'}">
<main>
<div class="words">
<img src="/icon.png" alt="" width="56" height="56">
<h1>${title}</h1>
<p>${words}</p>
${pairing ? '<label for="name">Name for this phone</label><input id="name" maxlength="40" autocomplete="off">' : ''}
</div>
<p id="said" role="alert"></p>
<button id="go" type="button">${button}</button>
</main>
<script src="/auth/passkey.js"></script>
<script src="/auth/lock.js"></script>
</body>
</html>`;
}
