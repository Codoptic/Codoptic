import { describe, expect, it } from 'vitest';
import { consoleLevelLabel, evidenceFromRuntimeEvent } from '../runEvidence';

describe('consoleLevelLabel', () => {
  it('names the levels a person reads, and reads anything unknown as a log line', () => {
    expect(consoleLevelLabel('error')).toBe('Error');
    expect(consoleLevelLabel('warning')).toBe('Warning');
    expect(consoleLevelLabel('warn')).toBe('Warning');
    expect(consoleLevelLabel('info')).toBe('Info');
    expect(consoleLevelLabel('debug')).toBe('Debug');
    expect(consoleLevelLabel('table')).toBe('Log');
    expect(consoleLevelLabel('')).toBe('Log');
  });
});

describe('evidenceFromRuntimeEvent', () => {
  it('reads a screenshot event into the artifact it names', () => {
    expect(
      evidenceFromRuntimeEvent('browser.screenshot.created', { artifact: { artifactId: 'a1' }, url: 'http://localhost/', title: 'Home' }, 'run-1'),
    ).toEqual({ kind: 'screenshot', runId: 'run-1', artifactId: 'a1', url: 'http://localhost/', title: 'Home' });
  });

  it('refuses a screenshot event with no artifact id', () => {
    expect(evidenceFromRuntimeEvent('browser.screenshot.created', { url: 'x' }, 'run-1')).toBeNull();
    expect(evidenceFromRuntimeEvent('browser.screenshot.created', { artifact: {} }, 'run-1')).toBeNull();
  });

  it('turns console lines into levelled lines, and keeps page text as plain strings', () => {
    const evidence = evidenceFromRuntimeEvent(
      'browser.console.message',
      { messages: [{ level: 'error', text: '<img src=x onerror=alert(1)>' }, { level: 'log', text: 'ok' }, { text: 'no level' }], omitted: 2 },
      'run-1',
    );
    expect(evidence).toEqual({
      kind: 'console',
      lines: [
        { levelLabel: 'Error', text: '<img src=x onerror=alert(1)>' },
        { levelLabel: 'Log', text: 'ok' },
        { levelLabel: 'Log', text: 'no level' },
      ],
      omitted: 2,
    });
  });

  it('ignores malformed console payloads rather than failing, and clips long lines', () => {
    expect(evidenceFromRuntimeEvent('browser.console.message', { messages: 'nope' }, 'r')).toEqual({ kind: 'console', lines: [], omitted: 0 });
    expect(evidenceFromRuntimeEvent('browser.console.message', { messages: [{ level: 'log', text: 'x'.repeat(900) }] }, 'r')).toMatchObject({
      lines: [{ text: 'x'.repeat(500) }],
    });
    expect(evidenceFromRuntimeEvent('browser.console.message', null, 'r')).toBeNull();
  });

  it('returns null for any other event', () => {
    expect(evidenceFromRuntimeEvent('browser.preview.started', { url: 'x' }, 'r')).toBeNull();
  });
});
