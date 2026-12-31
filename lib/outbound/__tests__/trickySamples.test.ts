import { describe, expect, it } from 'vitest';
import { toWhatsApp, splitWhatsApp, WHATSAPP_PIECE } from '../../tic/channels/whatsappFormat';
import { markdownMail } from '../email';
import { plainText, phoneText } from '../markdown';
import { slackText, splitSlack, SLACK_PIECE_LIMIT } from '../slack';
import { splitFormatted, telegramMessage, withoutFormatting } from '../telegram';

/**
 * Tricky made-up replies, fed to every outbound converter. Each sample names words that must survive in every form, so nothing
 * is lost; the checks then look for markup the client cannot show, a broken fence or link, a bad piece length and a cut emoji.
 */
interface Sample { name: string; markdown: string; words: string[]; urls?: string[] }

const longCode = Array.from({ length: 420 }, (_, index) => `const value${index} = compute(${index}, "a < b & c"); // line ${index}`).join('\n');
const longParagraph = `Start ${'word '.repeat(700)}[the label](https://example.com/long-link?x=1&y=2) finish words`;
const emojiRun = `${'x'.repeat(3400)}${'😀'.repeat(50)} tail words`;
const nine = Array.from({ length: 60 }, (_, index) => `Paragraph ${index} with **bold ${index}** words, a [link ${index}](https://example.com/p/${index}) and plain text to fill the space.`).join('\n\n');

const SAMPLES: Sample[] = [
  { name: 'nested lists with code', markdown: '- alpha\n  - beta\n    - gamma\n      ```\n      code inside gamma\n      ```\n- delta', words: ['alpha', 'beta', 'gamma', 'code inside gamma', 'delta'] },
  { name: 'table with pipes, links and bold', markdown: '| Name | Notes |\n|---|---|\n| `a\\|b` | [docs](https://example.com/a?x=1&y=2) **bold cell** |\n| c | d \\| e |', words: ['Name', 'Notes', 'bold cell', 'docs', 'd | e'], urls: ['https://example.com/a?x=1&y=2'] },
  { name: 'table with eight columns', markdown: '| c1 | c2 | c3 | c4 | c5 | c6 | c7 | c8 |\n|---|---|---|---|---|---|---|---|\n| 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |', words: ['c1', 'c5', 'c8', '1', '8'] },
  { name: 'code block with triple backticks', markdown: '````\nline one\n```\nfenced inside\n```\n````', words: ['line one', 'fenced inside'] },
  { name: 'very long code block', markdown: `\`\`\`ts\n${longCode}\n\`\`\``, words: ['value0', 'value419', 'line 419'] },
  { name: 'quote containing a list', markdown: '> intro line\n>\n> - one\n> - two\n>\n> 1. first ordered', words: ['intro line', 'one', 'two', 'first ordered'] },
  { name: 'task lists', markdown: '- [x] done item\n- [ ] open item\n  - [x] nested done', words: ['done item', 'open item', 'nested done'] },
  { name: 'links with brackets, underscores and query strings', markdown: 'See [the [notes]](https://example.com/a_b?q=1&r=two_words) and [plain](https://example.com/p_q_r).', words: ['the [notes]', 'plain'], urls: ['https://example.com/a_b?q=1&r=two_words', 'https://example.com/p_q_r'] },
  { name: 'bare URL with underscores', markdown: 'Visit https://example.com/some_path_here/file_name.html?a_b=c today.', words: ['Visit', 'today'], urls: ['https://example.com/some_path_here/file_name.html?a_b=c'] },
  { name: 'literal punctuation', markdown: 'Use a * b, 3*4, snake_case_name, about ~5 min, a < b > c & d, and #hash that is literal.', words: ['snake_case_name', '3*4', 'about', 'a < b > c & d', '#hash'] },
  { name: 'emoji next to bold', markdown: '**Ship it** 🚀 now and *great* 👍 ✅ done', words: ['Ship it', '🚀', 'great', '👍', '✅'] },
  { name: 'right-to-left and Japanese', markdown: 'مرحبا **بالعالم** and 日本語の**太字**テキスト。', words: ['بالعالم', '日本語の', '太字', 'テキスト'] },
  { name: 'inline maths', markdown: 'The area is $x^2 + y^2$ and $$\\sum_{i=1}^n i$$ shown.', words: ['area', 'x^2 + y^2', 'shown'] },
  { name: 'unclosed code block', markdown: 'Start here\n```python\nprint("hi")\nno closing fence', words: ['Start here', 'print("hi")', 'no closing fence'] },
  { name: 'unclosed bold', markdown: 'This is **unclosed bold and more words', words: ['unclosed bold and more words'] },
  { name: 'unclosed link', markdown: 'Read [the docs](https://example.com/unclosed and more text', words: ['Read', 'the docs', 'more text'] },
  { name: 'HTML tags', markdown: 'Press <kbd>Ctrl</kbd> then <b>bold html</b> and <script>alert(1)</script> <img src=x onerror=alert(1)> done.', words: ['Ctrl', 'bold html', 'done.'] },
  { name: 'Mermaid that parses', markdown: '```mermaid\nflowchart TD\n  A[Start] --> B[End]\n```', words: ['Start', 'End'] },
  { name: 'Mermaid that does not parse', markdown: '```mermaid\nflowchart TD\n  A[Start] --> B\n  B --> C ]\n```', words: ['Start', 'C'] },
  { name: 'three headings in a row', markdown: '# One\n## Two\n### Three\n\nBody text.', words: ['One', 'Two', 'Three', 'Body text.'] },
  { name: 'bold inside a heading', markdown: '# **Bold** title', words: ['Bold', 'title'] },
  { name: 'link whose URL has parentheses', markdown: '[wiki](https://en.wikipedia.org/wiki/Foo_(bar)) for more.', words: ['wiki', 'for more.'], urls: ['https://en.wikipedia.org/wiki/Foo_(bar)'] },
  { name: 'long paragraph with a long link', markdown: longParagraph, words: ['the label', 'finish words'], urls: ['https://example.com/long-link?x=1&y=2'] },
  { name: 'emoji run at a cut', markdown: emojiRun, words: ['tail words'] },
  { name: 'ordered step with a code block', markdown: '1. step one\n   ```\n   run this\n   ```\n2. step two', words: ['step one', 'run this', 'step two'] },
  { name: 'nine thousand characters', markdown: nine, words: ['Paragraph 0 with', 'bold 59', 'link 59', 'plain text to fill the space.'], urls: ['https://example.com/p/59'] },
];

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
/** Markup no chat or mail client draws: Markdown bold, Markdown links, HTML that the client would show as text, or headings. */
const RAW_MARKUP = /\*\*[^*\n]+\*\*|\]\(https?:[^\s)]*\)|<\/?(?:kbd|b|i|details|summary)\b|^#{1,6} /m;
const count = (text: string, mark: string) => text.split(mark).length - 1;

describe.each(SAMPLES)('sample: $name', ({ markdown, words, urls = [] }) => {
  const slackPieces = splitSlack(slackText(markdown));
  const whatsappPieces = splitWhatsApp(toWhatsApp(markdown));
  const telegram = telegramMessage(markdown);
  const telegramPieces = splitFormatted(telegram);
  const mail = markdownMail(markdown);

  it('keeps every word in Slack', () => {
    const all = slackPieces.join('\n');
    for (const word of words) expect(all).toContain(word.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
  });

  it('keeps every word in WhatsApp', () => {
    for (const word of words) expect(whatsappPieces.join('\n')).toContain(word);
  });

  it('keeps every word in Telegram, and in the phone and plain-text forms', () => {
    const all = `${withoutFormatting(telegram)}`;
    for (const word of words) expect(all).toContain(word);
    for (const text of [plainText(markdown), phoneText(markdown), mail.text]) {
      for (const word of words) expect(text).toContain(word);
    }
  });

  it('shows no Markdown or HTML markup the client cannot draw, outside code', () => {
    const slackOut = slackPieces.join('\n').replace(/```[\s\S]*?```/g, '');
    const waOut = whatsappPieces.join('\n').replace(/```[\s\S]*?```/g, '');
    for (const out of [slackOut, waOut, plainText(markdown), phoneText(markdown)]) {
      expect(out).not.toMatch(RAW_MARKUP);
    }
  });

  it('keeps Slack and WhatsApp fences balanced in every piece', () => {
    for (const piece of [...slackPieces, ...whatsappPieces]) expect(count(piece, '```') % 2).toBe(0);
  });

  it('keeps every piece within its client limit', () => {
    for (const piece of slackPieces) expect(piece.length).toBeLessThanOrEqual(SLACK_PIECE_LIMIT);
    for (const piece of whatsappPieces) expect(piece.length).toBeLessThanOrEqual(WHATSAPP_PIECE);
    for (const piece of telegramPieces) expect(piece.text.length).toBeLessThanOrEqual(4096);
  });

  it('never leaves half of an emoji at a piece end', () => {
    for (const piece of [...slackPieces, ...whatsappPieces, ...telegramPieces.map((part) => part.text), mail.html, plainText(markdown)]) {
      expect(piece).not.toMatch(LONE_SURROGATE);
    }
  });

  it('keeps each Telegram piece within the entity count Telegram takes', () => {
    for (const piece of telegramPieces) expect(piece.entities.length).toBeLessThanOrEqual(100);
  });

  it('sends no live HTML from the message in the email', () => {
    expect(mail.html).not.toMatch(/<(?:script|img|iframe)[\s>\/]/i);
  });

  it('keeps each Telegram entity inside its piece and each link address whole', () => {
    for (const piece of telegramPieces) {
      for (const entity of piece.entities) {
        expect(entity.offset).toBeGreaterThanOrEqual(0);
        expect(entity.offset + entity.length).toBeLessThanOrEqual(piece.text.length);
        if (entity.type === 'text_link') expect(entity.url).toMatch(/^https?:\/\//);
      }
    }
  });

  it('keeps each link address whole in one piece', () => {
    for (const url of urls) {
      const found = slackPieces.some((piece) => piece.includes(url)) || whatsappPieces.some((piece) => piece.includes(url));
      expect(found).toBe(true);
    }
  });

  it('keeps Slack link markup closed in every piece', () => {
    for (const piece of slackPieces) expect(piece).not.toMatch(/<https?:[^>]*$/);
  });
});
