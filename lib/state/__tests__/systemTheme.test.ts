import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followSystemTheme, useDiagramStore } from '../store';
import { systemTheme, writeUiPreference } from '../uiPreferences';

type Listener = () => void;
let matches = false;
let listeners: Listener[] = [];

beforeEach(() => {
  matches = false;
  listeners = [];
  window.localStorage.clear();
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return matches;
    },
    addEventListener: (_: string, fn: Listener) => listeners.push(fn),
    removeEventListener: (_: string, fn: Listener) => (listeners = listeners.filter((item) => item !== fn)),
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('the theme follows the system until the person chooses', () => {
  it('reads the system light setting', () => {
    matches = true;
    expect(systemTheme()).toBe('light');
    matches = false;
    expect(systemTheme()).toBe('dark');
  });

  it('changes with the system while nothing was chosen', () => {
    const stop = followSystemTheme();
    matches = true;
    listeners.forEach((fn) => fn());
    expect(useDiagramStore.getState().theme).toBe('light');
    stop();
    expect(listeners).toHaveLength(0);
  });

  it('keeps a theme the person chose with the switch', () => {
    writeUiPreference('theme', 'dark');
    const stop = followSystemTheme();
    useDiagramStore.setState({ theme: 'dark' });
    matches = true;
    listeners.forEach((fn) => fn());
    expect(useDiagramStore.getState().theme).toBe('dark');
    stop();
  });

  it('takes the system theme on start when nothing was saved, and the saved one when there is', () => {
    matches = true;
    useDiagramStore.getState().hydrateUiPreferences();
    expect(useDiagramStore.getState().theme).toBe('light');
    writeUiPreference('theme', 'dark');
    useDiagramStore.getState().hydrateUiPreferences();
    expect(useDiagramStore.getState().theme).toBe('dark');
  });
});
