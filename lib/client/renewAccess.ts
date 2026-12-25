'use client';

/**
 * The server makes a new access token each time it starts, and a page gets it when it loads. A page left open across a
 * restart would be refused until someone reloaded it, so the first refusal asks for the new one and tries again, once.
 */
let renewing: Promise<boolean> | null = null;

export function renewAccess(fetcher: typeof fetch = window.fetch): Promise<boolean> {
  renewing ??= fetcher('/', { method: 'HEAD', cache: 'no-store', headers: { 'x-codoptic-renew': '1' } })
    .then((response) => response.ok, () => false)
    .finally(() => {
      renewing = null;
    });
  return renewing;
}

export function withRenewedAccess(fetcher: typeof fetch): typeof fetch {
  return async (input, init) => {
    // A Request's body can be read once, so a second copy is kept for the second try.
    const again = input instanceof Request ? input.clone() : input;
    const response = await fetcher(input, init);
    if (response.status !== 401) return response;
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    const canSendAgain = !(init?.body instanceof ReadableStream);
    if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/') || !canSendAgain) return response;
    return (await renewAccess(fetcher)) ? fetcher(again, init) : response;
  };
}

const INSTALLED = Symbol.for('codoptic.renewAccess');

/** Every request the page makes goes through it, so no caller has to know about restarts. */
export function installRenewedAccess(): void {
  const page = window as Window & { [INSTALLED]?: boolean };
  if (page[INSTALLED]) return;
  page[INSTALLED] = true;
  window.fetch = withRenewedAccess(window.fetch.bind(window));
}
