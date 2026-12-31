import { describe, expect, it } from 'vitest';
import { buildNeeded, swiftMissingMessage, versionOf } from '../build';

describe('building the ask box app', () => {
  it('has a version that changes when the source or the icon changes', () => {
    expect(versionOf('swift one', 'icon')).toMatch(/^[0-9a-f]{12}$/);
    expect(versionOf('swift one', 'icon')).not.toBe(versionOf('swift two', 'icon'));
    expect(versionOf('swift one', 'icon')).not.toBe(versionOf('swift one', 'other icon'));
    expect(versionOf('swift one', 'icon')).toBe(versionOf('swift one', 'icon'));
  });

  it('builds only when the app is missing or the built version is different', () => {
    const v = versionOf('a', 'b');
    expect(buildNeeded({ version: v, appExists: false, appIsOurs: false, built: null })).toBe(true);
    expect(buildNeeded({ version: v, appExists: true, appIsOurs: true, built: v })).toBe(false);
    expect(buildNeeded({ version: v, appExists: true, appIsOurs: true, built: 'old' })).toBe(true);
  });

  it('never replaces an app of another name or maker that sits in the same place', () => {
    const v = versionOf('a', 'b');
    expect(buildNeeded({ version: v, appExists: true, appIsOurs: false, built: v })).toBe('taken');
  });

  it('says in one line how to install the Swift compiler', () => {
    expect(swiftMissingMessage()).toBe('The Swift compiler is missing. In Terminal, run xcode-select --install, then try again.');
  });
});
