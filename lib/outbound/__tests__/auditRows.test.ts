import { describe, expect, it } from 'vitest';
import { plainText } from '../markdown';
import { slackText } from '../slack';
import { ntfyMessage } from '../../alerts/message';
import { markdownMail } from '../email';
import { telegramMessage, withoutFormatting } from '../telegram';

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

describe('details in every outbound form', () => {
  const block = '<details><summary>More</summary>hidden body</details>';
  const inline = 'Open <details><summary>More</summary>hidden body</details> now';
  const emailText = (source: string) => { const html = markdownMail(source).html; return html.slice(html.indexOf('<body')).replace(/<[^>]+>/g, ' '); };

  it('keeps the summary and the body of a block in plain text, Telegram and email', () => {
    for (const text of [plainText(block), withoutFormatting(telegramMessage(block)), emailText(block)]) {
      expect(text).toContain('More');
      expect(text).toContain('hidden body');
    }
  });

  it('keeps a space between the summary and the body of an inline details in Telegram and email', () => {
    for (const text of [withoutFormatting(telegramMessage(inline)), emailText(inline)]) {
      expect(text).not.toContain('Morehidden');
      expect(text).toContain('hidden body');
    }
  });
});
