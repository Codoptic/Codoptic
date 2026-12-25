import type { BrowserConsoleEntry, BrowserDiagnostics } from '../browserController';

/**
 * What a rendered page shows and how the checks turn it into findings. Every finding starts with "FAILED", so the
 * before-change comparison (validationBaseline.ts) reads it as a failure line and counts it like any other.
 */

/** Waits until the page has stopped changing: fonts loaded and no DOM change for 400 ms, at most 4 s. */
export const SETTLE_SCRIPT = `(async () => {
  if (document.fonts && document.fonts.ready) await document.fonts.ready;
  await new Promise((resolve) => {
    let finished = false;
    let quiet = setTimeout(done, 400);
    const cap = setTimeout(done, 4000);
    const observer = new MutationObserver(() => {
      clearTimeout(quiet);
      quiet = setTimeout(done, 400);
    });
    function done() {
      if (finished) return;
      finished = true;
      clearTimeout(quiet);
      clearTimeout(cap);
      observer.disconnect();
      resolve();
    }
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  return true;
})()`;

/**
 * Measures the layout at the current width. Only the page's own geometry and text are read. An element hidden by a clipping
 * ancestor is not counted, since the reader cannot reach it.
 */
export const LAYOUT_SCRIPT = `(() => {
  const viewport = window.innerWidth;
  const root = document.documentElement;
  const body = document.body;
  const visible = (element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const clipped = (element) => {
    const rect = element.getBoundingClientRect();
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const overflow = getComputedStyle(parent).overflowX;
      if (overflow !== 'hidden' && overflow !== 'clip') continue;
      const box = parent.getBoundingClientRect();
      if (rect.right > box.right + 1 || rect.left < box.left - 1) return true;
    }
    return false;
  };
  const label = (element) => {
    let name = element.tagName.toLowerCase();
    if (element.id) name += '#' + element.id;
    else if (typeof element.className === 'string' && element.className.trim()) name += '.' + element.className.trim().split(/\\s+/)[0];
    const text = (element.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 40);
    return text ? name + ' "' + text + '"' : name;
  };
  const all = body ? Array.from(body.querySelectorAll('*')) : [];
  const overflowing = all
    .filter((element) => visible(element) && !clipped(element) && element.getBoundingClientRect().right > viewport + 1)
    .sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right)
    .slice(0, 3)
    .map((element) => ({ element: label(element), right: Math.round(element.getBoundingClientRect().right) }));
  const outside = all
    .filter((element) => element.matches('a[href],button,input,select,textarea,[role="button"]') && visible(element) && !clipped(element))
    .filter((element) => {
      const rect = element.getBoundingClientRect();
      return rect.right > viewport + 1 || rect.left < -1;
    })
    .slice(0, 3)
    .map((element) => {
      const rect = element.getBoundingClientRect();
      return { element: label(element), left: Math.round(rect.left), right: Math.round(rect.right) };
    });
  const brokenImages = Array.from(document.images)
    .filter((image) => image.complete && image.naturalWidth === 0 && (image.getAttribute('src') || '') !== '')
    .slice(0, 3)
    .map((image) => (image.getAttribute('src') || '').slice(0, 120));
  const text = body ? (body.innerText || '').trim() : '';
  const media = document.querySelectorAll('img,svg,canvas,video,picture,iframe').length;
  return {
    viewport,
    scrollWidth: root.scrollWidth,
    clientWidth: root.clientWidth,
    overflowing,
    outside,
    brokenImages,
    blank: text.length === 0 && media === 0,
  };
})()`;

export interface LayoutFacts {
  viewport: number;
  scrollWidth: number;
  clientWidth: number;
  overflowing: Array<{ element: string; right: number }>;
  outside: Array<{ element: string; left: number; right: number }>;
  brokenImages: string[];
  blank: boolean;
}

const MAX_LINE_CHARS = 240;
const MAX_ITEMS = 3;

/** The findings for one page at one width. Each is a line a person can act on: the page, the width, the element and the measurement. */
export function findingsFor(input: {
  route: string;
  width: number;
  origin: string;
  diagnostics: BrowserDiagnostics;
  layout: LayoutFacts | null;
}): string[] {
  const where = `${input.route} at ${input.width}px`;
  const line = (problem: string) => clip(`FAILED ${where}: ${problem}`);
  const findings: string[] = [];
  for (const entry of input.diagnostics.consoleEntries.filter((item) => item.level === 'error').slice(0, MAX_ITEMS)) {
    findings.push(line(`console error: ${entry.text.replace(/\s+/g, ' ').trim()}`));
  }
  for (const message of input.diagnostics.pageErrors.slice(0, MAX_ITEMS)) {
    findings.push(line(`uncaught exception: ${message.replace(/\s+/g, ' ').trim()}`));
  }
  for (const failure of sameOriginFailures(input.diagnostics, input.origin).slice(0, MAX_ITEMS)) {
    findings.push(line(`same-origin request failed: ${failure}`));
  }
  const layout = input.layout;
  if (layout) {
    if (layout.blank) findings.push(line('blank page: the body has no text and no picture'));
    if (layout.scrollWidth > layout.clientWidth + 1) {
      const widest = layout.overflowing[0];
      findings.push(
        line(
          `horizontal overflow: the page is ${layout.scrollWidth}px wide on a ${layout.viewport}px screen` +
            (widest ? `. Widest element: ${widest.element} ends at ${widest.right}px` : ''),
        ),
      );
    }
    for (const control of layout.outside.slice(0, MAX_ITEMS)) {
      findings.push(line(`control outside the screen: ${control.element} runs from ${control.left}px to ${control.right}px on a ${layout.viewport}px screen`));
    }
    for (const source of layout.brokenImages.slice(0, MAX_ITEMS)) {
      findings.push(line(`broken image: ${source}`));
    }
  }
  return findings;
}

/** Non-error console lines and the warnings a person should see with the page, shown as the run's console evidence. */
export function consoleLinesToShow(entries: BrowserConsoleEntry[]): BrowserConsoleEntry[] {
  return entries.filter((entry) => entry.level === 'error' || entry.level === 'warning' || entry.level === 'warn');
}

/**
 * Requests the page made to its own origin that failed: a network failure or a status of 400 or more. Web socket traffic,
 * the favicon and aborted navigations are not failures of the page.
 */
export function sameOriginFailures(diagnostics: BrowserDiagnostics, origin: string): string[] {
  const failures: string[] = [];
  for (const entry of diagnostics.networkErrors) {
    if (/^BLOCKED /.test(entry) || /ERR_ABORTED/.test(entry)) continue;
    const parts = entry.split(' ');
    const url = parts[1] ?? '';
    if (sameOrigin(url, origin) && !isIgnoredUrl(url)) failures.push(entry);
  }
  for (const entry of diagnostics.responseErrors) {
    const parts = entry.split(' ');
    const url = parts[2] ?? '';
    if (sameOrigin(url, origin) && !isIgnoredUrl(url)) failures.push(entry);
  }
  return failures;
}

function sameOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

function isIgnoredUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'ws:' || parsed.protocol === 'wss:' || parsed.pathname === '/favicon.ico';
  } catch {
    return true;
  }
}

/** Keeps one finding to a readable line. */
function clip(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > MAX_LINE_CHARS ? `${flat.slice(0, MAX_LINE_CHARS - 1)}…` : flat;
}
