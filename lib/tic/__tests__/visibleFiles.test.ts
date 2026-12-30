// @vitest-environment node
/** A tool result that made files keeps its file cards on the screen, so a picture is in the chat where it was made. Other tool results stay on the Mac. */
import { describe, expect, it } from 'vitest';
import { visibleEntries } from '../conversations';
import type { Entry } from '../types';

const base = { at: 1, via: 'mac' as const };

describe('what the screen shows of tool results', () => {
  it('keeps a tool result that made files, with its files', () => {
    const picture = { path: 'images/job1-1.png', mime: 'image/png', name: 'job1-1.png', job: 'job1' };
    const shown = visibleEntries([{ ...base, id: 'e1', role: 'tool', text: '', files: [picture] } as Entry]);
    expect(shown).toHaveLength(1);
    expect(shown[0]!.files).toEqual([picture]);
  });

  it('still keeps other tool results off the screen', () => {
    expect(visibleEntries([{ ...base, id: 'e2', role: 'tool', text: 'Read 3 lines of a file.' } as Entry])).toEqual([]);
  });
});
