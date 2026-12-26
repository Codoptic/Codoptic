import { useEffect, type RefObject } from 'react';

/**
 * A drawer over the canvas takes focus when it opens, and gives focus back to what had it when it closes. Focus that the
 * person has moved somewhere else is left where it is.
 */
export function useDrawerFocus(open: boolean, drawer: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = drawer.current;
    if (!open || !element) return;
    const returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element.focus({ preventScroll: true });
    return () => {
      // By now the drawer is gone, so focus that was inside it has fallen back to the page.
      const active = document.activeElement;
      if (returnTo?.isConnected && (!active || active === document.body || element.contains(active))) returnTo.focus({ preventScroll: true });
    };
  }, [open, drawer]);
}
