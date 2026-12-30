import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ntfyMessage, type AlertMessage } from '@/lib/alerts/message';

/** An ntfy message passes through the ntfy server, and anyone who knows the topic can read it. So it never holds an answer. */
const approval: AlertMessage = {
  headline: 'May the agent do this?',
  project: 'demo',
  task: 'Tidy the build',
  body: 'Remove the build folder?',
  detail: 'rm -rf build',
  choices: [
    { label: 'Approve', say: 'APPROVE', tone: 'go' },
    { label: 'Decline', say: 'DECLINE', tone: 'stop' },
  ],
  open: 'https://codoptic.example.test/phone?run=r1',
  urgent: true,
};

describe('ntfy messages never hold an answer', () => {
  it('offers one "Open to answer" link to the approval, and no button that posts', () => {
    const message = ntfyMessage(approval);
    expect(message.actions).toEqual([{ action: 'view', label: 'Open to answer', url: 'https://codoptic.example.test/phone?run=r1', clear: true }]);
    expect(message.click).toBe('https://codoptic.example.test/phone?run=r1');
    expect(JSON.stringify(message)).not.toContain('APPROVE');
    expect(JSON.stringify(message)).not.toContain('DECLINE');
  });

  it('offers no link when Codoptic is not reachable from the phone', () => {
    const message = ntfyMessage({ ...approval, open: undefined });
    expect(message.actions).toBeUndefined();
    expect(message.click).toBeUndefined();
  });

  it('never has an action that posts a body, in any alert', () => {
    for (const variant of [approval, { ...approval, choices: [] }, { ...approval, urgent: false }]) {
      for (const action of ntfyMessage(variant).actions ?? []) expect(action).not.toHaveProperty('body');
    }
  });

  it('is not built anywhere in the alerts code: no http action and no code in a button', () => {
    const dir = path.resolve(__dirname, '..');
    for (const file of readdirSync(dir).filter((name) => name.endsWith('.ts') && !name.includes('.test.'))) {
      const text = readFileSync(path.join(dir, file), 'utf8');
      expect(text, `${file} builds an ntfy button that posts`).not.toMatch(/action: 'http'/);
      expect(text, `${file} puts a code in an ntfy button body`).not.toMatch(/body: `\$\{(code|choice\.code|reply\.code)\}/);
    }
  });
});
