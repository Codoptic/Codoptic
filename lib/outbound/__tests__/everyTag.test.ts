import { describe, expect, it } from 'vitest';
import { toWhatsApp } from '../../tic/channels/whatsappFormat';
import { ALLOWED_HTML_TAGS } from '@/lib/markdown/html';
import { markdownMail } from '../email';
import { plainText, phoneText } from '../markdown';
import { slackText } from '../slack';
import { telegramMessage, withoutFormatting } from '../telegram';

/** Every allow-listed tag, as a block and inside a sentence, in every outbound form. The words of each must survive. */
const sample = (tag: string, word: string) => {
  if (tag === 'details') return `<details><summary>SUM${word}</summary>BODY${word}</details>`;
  if (tag === 'br') return 'line<br>break';
  return `<${tag}>${word}</${tag}>`;
};
const wordsOf = (tag: string, word: string) => (tag === 'details' ? [`SUM${word}`, `BODY${word}`] : tag === 'br' ? ['line', 'break'] : [word]);

const forms: Array<[string, (source: string) => string]> = [
  ['Slack', slackText],
  ['WhatsApp', toWhatsApp],
  ['Telegram', (source) => withoutFormatting(telegramMessage(source))],
  ['email page', (source) => { const html = markdownMail(source).html; return html.slice(html.indexOf('<body')); }],
  ['plain text', plainText],
  ['phone words', phoneText],
];

describe('every allow-listed tag, in every outbound form', () => {
  for (const tag of ALLOWED_HTML_TAGS) {
    it.each(forms)(`keeps the words of <${tag}> as a block in %s`, (_, convert) => {
      const word = `W${tag}`;
      const out = convert(`Before\n\n${sample(tag, word)}\n\nAfter`);
      expect(out).toContain('Before');
      expect(out).toContain('After');
      for (const expected of wordsOf(tag, word)) expect(out).toContain(expected);
    });

    it.each(forms)(`keeps the words of <${tag}> inside a sentence in %s`, (_, convert) => {
      const word = `W${tag}`;
      const out = convert(`Before ${sample(tag, word)} after`);
      expect(out).toContain('Before');
      expect(out).toContain('after');
      for (const expected of wordsOf(tag, word)) expect(out).toContain(expected);
    });
  }

  it.each(forms)('never turns a message with words into an empty string in %s', (_, convert) => {
    for (const source of [`<details><summary>Logs</summary>BODY</details>`, '<kbd>K</kbd>', '<mark>M</mark>']) {
      expect(convert(source).trim()).not.toBe('');
    }
  });
});
