import { describe, expect, it } from 'vitest';
import { plainText } from '../markdown';
import { slackText } from '../slack';
import { ntfyMessage } from '../../alerts/message';

describe('audit rows: definitions, table widths and cut text', () => {
  it('links a reference whose definition comes first in the message', () => {
    expect(slackText('[1]: https://example.com/docs\n\nSee [1].')).toContain('<https://example.com/docs|1>');
  });

  it('lines up a table whose cells hold wide characters', () => {
    expect(plainText('| a | b |\n|---|---|\n| 中文 | x |\n| y | z |')).toBe('a    | b\n-----|--\n中文 | x\ny    | z');
  });

  it('never ends a cut detail on half an emoji', () => {
    const { message } = ntfyMessage({ headline: 'Approve', project: 'demo', task: 'Task', choices: [], urgent: false, detail: `a${'😀'.repeat(700)}`, body: 'Run this', });
    expect(message).not.toMatch(/[\uD800-\uDBFF]\n/);
  });
});
