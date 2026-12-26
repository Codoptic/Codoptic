import { describe, expect, it } from 'vitest';
import { splitAttached, withAttached } from '../attachmentLimits';
import { RunFeed } from '../feed';
import { agentMessageText } from '@/lib/code-space/agent/displaySanitizer';

const picture = { name: 'picture-1.jpg', kind: 'picture' as const, kb: 120, path: '/state/_attachments/0b0e7c1e-1111-4222-8333-444455556666/1-picture-1.jpg' };
const notes = { name: 'notes (v2).txt', kind: 'text' as const, kb: 3, path: '/state/_attachments/0b0e7c1e-1111-4222-8333-444455556667/1-notes (v2).txt' };

describe('what a person attached to a message', () => {
  it('is told apart from their words, and named without its place on the Mac', () => {
    const { text, files } = splitAttached(withAttached('Use these as wallpapers', [picture]));
    expect(text).toBe('Use these as wallpapers');
    expect(files).toEqual([{ id: '0b0e7c1e-1111-4222-8333-444455556666/1-picture-1.jpg', name: 'picture-1.jpg', kind: 'picture', kb: 120 }]);
  });

  it('joins files already listed into one list', () => {
    const { text, files } = splitAttached(withAttached(withAttached('Look', [notes]), [picture]));
    expect(text).toBe('Look');
    expect(files.map((file) => file.name)).toEqual(['notes (v2).txt', 'picture-1.jpg']);
  });

  it('leaves a message alone when it lists nothing', () => {
    expect(splitAttached('Hello')).toEqual({ text: 'Hello', lines: [], files: [] });
    expect(splitAttached('Hi\n\nThe person attached these files. But no list').files).toEqual([]);
  });

  it('shows beside the message in the phone feed', () => {
    const items = new RunFeed({ text: withAttached('Use these', [picture]), at: 1 }).take().items;
    expect(items[0]).toMatchObject({ kind: 'you', text: 'Use these', files: [{ kind: 'picture' }] });
  });
});

it('keeps the lines that mark a written file out of what the agent said', () => {
  expect(agentMessageText('Now the module:\n\n@@FILE_TEXT@@\nconst a = 1;\n@@END_OF_FILE@@')).toBe('Now the module:\n\nconst a = 1;');
  expect(agentMessageText('The line `@@FILE_TEXT@@` opens a file.')).toBe('The line `@@FILE_TEXT@@` opens a file.');
});
