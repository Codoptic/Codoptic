/**
 * A sign-in page opens in a new tab. The tab is opened inside the press itself, so the browser counts it as the person's own click;
 * it is pointed at the address once the service answers. Without a tab (blocked), the caller shows a link instead.
 */
export function openSignInTab(): Window | null {
  const tab = window.open('about:blank', '_blank');
  if (tab) {
    try {
      tab.opener = null;
    } catch {
      // A browser that will not let us clear the opener still has the tab.
    }
  }
  return tab;
}

export function pointTab(tab: Window | null, url: string): boolean {
  if (!tab) return false;
  tab.location.href = url;
  return true;
}
