// Forwards every request to the Codoptic gateway on the Mac, through the tunnel. It holds no secret and decides nothing:
// sign-in and every rule about what a phone may do live in the gateway (lib/remote).
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const headers = new Headers(request.headers);
    headers.set('x-forwarded-host', url.host);
    headers.set('x-forwarded-proto', 'https');
    // The visitor's address as the edge gave it, passed on with the secret proof only this Worker can make. Whatever a client
    // sent under these names is replaced or removed here. Without a secret set on the Worker, the gateway ignores the header.
    headers.delete('x-codoptic-visitor');
    headers.delete('x-codoptic-visitor-proof');
    headers.set('x-codoptic-visitor', request.headers.get('cf-connecting-ip') || 'unknown');
    if (env.VISITOR_PROOF) headers.set('x-codoptic-visitor-proof', env.VISITOR_PROOF);
    try {
      return await env.MAC.fetch(`http://127.0.0.1:${env.PORT}${url.pathname}${url.search}`, {
        method: request.method,
        headers,
        body: request.body,
        redirect: 'manual',
      });
    } catch {
      const offline = 'Your Mac is not reachable. Codoptic may be closed, or the Mac may be asleep or offline.';
      const wantsPage = (request.headers.get('accept') || '').includes('text/html');
      return wantsPage
        ? new Response(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="15"><title>Codoptic is offline</title><style>:root{color-scheme:light dark}body{font:17px/1.5 system-ui;margin:0;min-height:100dvh;display:grid;place-content:center;padding:24px;text-align:center}p{max-width:34ch;opacity:.75}</style><h1>Codoptic is offline</h1><p>${offline} This page tries again every 15 seconds.</p></html>`, { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
        : Response.json({ error: { code: 'mac_offline', message: offline } }, { status: 503, headers: { 'cache-control': 'no-store' } });
    }
  },
};
