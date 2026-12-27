/** Where the phone page is: a tab, or one session open. Kept in the address, so Back and a reload go where they went. */
export type Tab = 'sessions' | 'new' | 'more';
export interface Place { tab: Tab; run: string | null }

const TABS: readonly Tab[] = ['sessions', 'new', 'more'];

/** The place a query string names. Anything unknown is the list of sessions. */
export function placeFrom(search: string): Place {
  const query = new URLSearchParams(search);
  const tab = query.get('tab');
  const run = query.get('run');
  // An open session wins over the tab, as it always has; ?new=1 opens the new session form.
  if (run) return { tab: 'sessions', run };
  if (query.get('new') === '1') return { tab: 'new', run: null };
  return { tab: TABS.includes(tab as Tab) ? (tab as Tab) : 'sessions', run: null };
}

export const addressOf = ({ tab, run }: Place): string => (run ? `/phone?run=${encodeURIComponent(run)}` : tab === 'sessions' ? '/phone' : `/phone?tab=${tab}`);
