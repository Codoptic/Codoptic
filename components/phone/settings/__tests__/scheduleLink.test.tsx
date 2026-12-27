// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { placeFrom, addressOf } from '../../place';
import { ScheduleLink } from '../SchedulesPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
  host = null;
});

describe('Schedules on the sessions list', () => {
  it('is one link to the Schedules page in Settings, not a second list', () => {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    const onOpen = vi.fn();
    act(() => root!.render(<ScheduleLink onOpen={onOpen} />));
    expect(host.querySelectorAll('[role="switch"]')).toHaveLength(0);
    expect(host.querySelectorAll('button')).toHaveLength(1);
    act(() => host!.querySelector('button')!.click());
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it('opens the one Schedules page, which the address names', () => {
    expect(addressOf({ tab: 'more', run: null, settings: 'schedules' })).toBe('/phone?settings=schedules');
    expect(placeFrom('?settings=schedules')).toEqual({ tab: 'more', run: null, settings: 'schedules' });
  });
});
