import { describe, expect, it } from 'vitest';
import { markdownMail } from '../email';
import { telegramMessage, withoutFormatting } from '../telegram';
import { plainText } from '../markdown';

/** One table of cases for the three outbound forms: plain words, the email page and the Telegram entities. */
const cases: Array<[string, string, string]> = [
  ['stars between digits', '2*3*4', '2*3*4'],
  ['stars between letters', 'a*b*c and x**y**z', 'a*b*c and x**y**z'],
  ['snake_case', 'snake_case_name', 'snake_case_name'],
  ['__init__', 'call __init__ now', 'call __init__ now'],
  ['a dollar path', 'run $PATH now', 'run $PATH now'],
  ['angle brackets', 'Array<string> and <T>', 'Array<string> and <T>'],
  ['a single tilde', 'about ~5 and ~10', 'about ~5 and ~10'],
  ['a line break', 'line one\nline two', 'line one\nline two'],
  ['an emoji', 'ship 🚀 now', 'ship 🚀 now'],
  ['right-to-left', 'مرحبا بالعالم', 'مرحبا بالعالم'],
  ['CJK', '中文字符测试', '中文字符测试'],
];

describe('outbound Markdown, case by case', () => {
  it.each(cases)('keeps the words of %s in plain text', (_, source, words) => {
    expect(plainText(source)).toBe(words);
  });

  it.each(cases)('keeps the words of %s in Telegram', (_, source, words) => {
    expect(withoutFormatting(telegramMessage(source))).toBe(words);
  });

  it.each(cases)('keeps the words of %s in the email page', (_, source, words) => {
    const { html } = markdownMail(source);
    const body = html.slice(html.indexOf('<body'));
    const text = body.replace(/<br>/g, '\n').replace(/<[^>]+>/g, '').replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
    expect(text).toContain(words);
  });

  it('keeps a double tilde as a strike in the email page and in Telegram, and as typed in plain text', () => {
    expect(markdownMail('it is ~~gone~~').html).toContain('<del>gone</del>');
    expect(telegramMessage('it is ~~gone~~').entities.map((e) => e.type)).toEqual(['strikethrough']);
    expect(plainText('it is ~~gone~~')).toBe('it is ~~gone~~');
  });

  it('draws a numbered list from 3 with the same start in the email page', () => {
    expect(markdownMail('3. three').html).toContain('<ol start="3"');
  });

  it('keeps a line break in the email page as a break', () => {
    expect(markdownMail('line one\nline two').html).toContain('line one<br>line two');
  });

  it('shows a Mermaid block in the email as a label and its source in a block', () => {
    const { html, text } = markdownMail('```mermaid\nflowchart TD\n  A --> B\n```');
    expect(html).toContain('Mermaid diagram (source)');
    expect(html).toContain('A --&#62; B');
    expect(text).toContain('A --> B');
  });

  it('shows an unfinished Mermaid block as its source, not an error', () => {
    expect(markdownMail('```mermaid\nflowchart TD\n  A -->').text).toContain('A -->');
  });
});
