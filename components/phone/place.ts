/** Where the phone page is: a tab (Tic opens first), one session open, a project's files, git or terminal, or a page of settings. Kept in the address, so Back and a reload go where they went. */
export type Tab = 'tic' | 'sessions' | 'new' | 'more';
export type ProjectView = 'files' | 'git' | 'terminal';
export type SettingsPage = 'models' | 'agents' | 'analytics' | 'keys' | 'budgets' | 'alerts' | 'schedules' | 'tools' | 'health' | 'plugins';
export interface Place { tab: Tab; run: string | null; project?: { id: string; name: string; view: ProjectView }; settings?: SettingsPage }

const TABS: readonly Tab[] = ['tic', 'sessions', 'new', 'more'];
const VIEWS: readonly ProjectView[] = ['files', 'git', 'terminal'];
const PAGES: readonly SettingsPage[] = ['models', 'agents', 'analytics', 'keys', 'budgets', 'alerts', 'schedules', 'tools', 'health', 'plugins'];

/** The place a query string names. Anything unknown is Tic, the first tab. */
export function placeFrom(search: string): Place {
  const query = new URLSearchParams(search);
  const tab = query.get('tab');
  const run = query.get('run');
  // An open session wins over the tab, as it always has; ?new=1 opens the new session form.
  if (run) return { tab: 'sessions', run };
  if (query.get('new') === '1') return { tab: 'new', run: null };
  const at = query.get('at');
  if (at && /^[a-f0-9]{16}$/.test(at)) {
    const view = query.get('view') as ProjectView;
    return { tab: 'sessions', run: null, project: { id: at, name: (query.get('name') ?? 'Project').slice(0, 200), view: VIEWS.includes(view) ? view : 'files' } };
  }
  const settings = query.get('settings') as SettingsPage;
  if (PAGES.includes(settings)) return { tab: 'more', run: null, settings };
  return { tab: TABS.includes(tab as Tab) ? (tab as Tab) : 'tic', run: null };
}

export function addressOf({ tab, run, project, settings }: Place): string {
  if (run) return `/phone?run=${encodeURIComponent(run)}`;
  if (project) return `/phone?at=${project.id}&name=${encodeURIComponent(project.name)}&view=${project.view}`;
  if (settings) return `/phone?settings=${settings}`;
  return tab === 'tic' ? '/phone' : `/phone?tab=${tab}`;
}
