/**
 * The browser a design is drawn in for export. A design is untrusted content: its pages may name a picture or a font on the
 * network, so every request a page makes is refused except the design's own data addresses. Scripts are off in the offline
 * document as well (its content security policy), so nothing in a design runs or reaches out during an export.
 */
import type { Browser } from 'playwright';

/** Only inline data, blob and about addresses load. Anything with a web, file or other address is refused. */
export function isAllowedRequest(url: string): boolean {
  return /^(data|blob|about):/i.test(url);
}

/** Wraps a browser so every page it opens refuses outside requests. The export library only calls newPage, so only that is wrapped. */
export function guardBrowser(browser: Browser): Browser {
  const guarded = {
    newPage: async (options?: Parameters<Browser['newPage']>[0]) => {
      const page = await browser.newPage(options);
      await page.route('**/*', (route) => (isAllowedRequest(route.request().url()) ? route.continue() : route.abort('blockedbyclient')));
      return page;
    },
  };
  return guarded as unknown as Browser;
}
