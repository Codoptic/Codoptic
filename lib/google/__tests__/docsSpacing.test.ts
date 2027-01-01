/**
 * A6, spacing: a person, a link to a file, a date and a picture inside a line are set off from the words either side, so the text
 * read out never runs them together ("Pat ExampleBudget file" was the fault). Fixtures are the Docs reply's shape.
 */
import { describe, expect, it } from 'vitest';
import { bodyText } from '../office';

const line = (elements: unknown[]) => [{ paragraph: { elements } }] as never;

describe('words inside a Doc line are not run together', () => {
  it('a person, a link to a file and a picture with no spaces of their own are set apart', () => {
    const text = bodyText(line([
      { person: { personProperties: { name: 'Pat Example', email: 'pat@example.com' } } },
      { richLink: { richLinkProperties: { title: 'Budget file' } } },
      { inlineObjectElement: { inlineObjectId: 'img1' } },
      { textRun: { content: 'Header:\n' } },
    ]));
    expect(text).toBe('Pat Example Budget file [picture not read] Header:\n');
  });

  it('a date between two words keeps one space either side', () => {
    const text = bodyText(line([
      { textRun: { content: 'Due' } },
      { dateElement: { dateElementProperties: { displayText: '5 Jan 2027' } } },
      { textRun: { content: 'later\n' } },
    ]));
    expect(text).toBe('Due 5 Jan 2027 later\n');
  });

  it('a line with no person, link, date or picture keeps its spacing as it is', () => {
    const text = bodyText(line([{ textRun: { content: 'Two  spaces stay\n' } }]));
    expect(text).toBe('Two  spaces stay\n');
  });
});
