import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { toWhatsApp } from '../../tic/channels/whatsappFormat';
import { markdownMail } from '../email';
import { plainText, phoneText } from '../markdown';
import { slackText } from '../slack';
import { telegramMessage, withoutFormatting } from '../telegram';

/** The demanding sample of the rendering audit, in every outbound form. No word of it may be lost. */
const source = readFileSync(path.resolve('lib/outbound/__tests__/demandingSample.md'), 'utf8');
/**
 * The words the reader should get. Markup is not text: tags, entity names, code fence languages, reference definitions and the
 * labels of reference links are taken out first, as each form draws them in its own way.
 */
const TEXT_ONLY = source
  .replace(/<\/?[a-z][^>]*>/gi, ' ')
  .replace(/&[a-z]+;/gi, ' ')
  .replace(/^((?:\s*>)*\s*)(```|~~~)[^\n]*$/gm, '$1$2')
  .replace(/^\[[^\]]+\]:.*$/gm, ' ')
  .replace(/\]\[[^\]]*\]/g, ']');
const wordsOf = (text: string) => new Set(text.match(/[\p{L}\p{N}]{3,}/gu) ?? []);

describe('the demanding sample, in every outbound form', () => {
  const outputs: Array<[string, string]> = [
    ['Slack', slackText(source)],
    ['WhatsApp', toWhatsApp(source)],
    ['Telegram', withoutFormatting(telegramMessage(source))],
    ['email page', markdownMail(source).html],
    ['plain text', plainText(source)],
    ['phone words', phoneText(source)],
  ];

  it.each(outputs)('keeps every word of the sample in %s', (_, output) => {
    const missing = [...wordsOf(TEXT_ONLY)].filter((word) => !output.includes(word));
    expect(missing).toEqual([]);
  });
});
