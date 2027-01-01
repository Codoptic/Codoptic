// @vitest-environment node
/**
 * V11 point 3: words no visitor can read stay out of the copy. Text in defs, clipPath, mask, symbol and pattern; text under a
 * mask-image; the value of hidden, checkbox, radio, password and file fields. A button's label (its value) stays. Chromium draws
 * the boards, so these tests need Playwright's Chromium.
 */
import { describe, expect, it } from 'vitest';
import { removeHiddenText } from '@/lib/share/hiddenText';
import type { ShareSnapshot } from '@/lib/share/snapshot';

const HTML = `<div style="width:300px;height:220px;position:relative">
<p>Visible words</p>
<p style="mask-image:linear-gradient(rgba(0,0,0,0),rgba(0,0,0,0))">MASKED_WORD</p>
<svg width="120" height="40"><defs><text x="5" y="20">DEFS_WORD</text></defs><clipPath><text x="5" y="30">CLIP_WORD</text></clipPath></svg>
<input type="hidden" name="t" value="HIDDEN_VALUE">
<input type="checkbox" value="CHECK_VALUE">
<input type="password" value="PASS_VALUE">
<input type="file" value="FILE_VALUE">
<input type="submit" value="BUTTON_LABEL">
</div>`;

function snapshotOf(html: string): ShareSnapshot {
  return { format: 1, title: 'Unseen', revision: 1, createdAt: 0, css: '', boards: [{ id: 'b1', name: 'Board', kind: 'screen', w: 400, h: 300, html, play: {} }], states: [] };
}

describe('words no visitor can read', () => {
  it('takes them out of the copy and lists them; a button label stays', async () => {
    const checked = await removeHiddenText(snapshotOf(HTML));
    const copy = checked.snapshot.boards[0]!.html;
    for (const word of ['DEFS_WORD', 'CLIP_WORD', 'MASKED_WORD', 'HIDDEN_VALUE', 'CHECK_VALUE', 'PASS_VALUE', 'FILE_VALUE']) {
      expect(copy, word).not.toContain(word);
    }
    expect(copy).toContain('Visible words');
    expect(copy).toContain('BUTTON_LABEL');
    const listed = checked.removedTexts.map((t) => t.text).join('|');
    for (const word of ['DEFS_WORD', 'CLIP_WORD', 'MASKED_WORD', 'HIDDEN_VALUE', 'CHECK_VALUE', 'PASS_VALUE', 'FILE_VALUE']) {
      expect(listed, `${word} is listed`).toContain(word);
    }
  });

  it('never offers Keep it on a word in defs, a clip path or a field value, and the password is never kept', async () => {
    const checked = await removeHiddenText(snapshotOf(HTML));
    const byWord = (word: string) => checked.removedTexts.find((t) => t.text.includes(word));
    expect(byWord('DEFS_WORD')?.keepable).toBe(false);
    expect(byWord('CLIP_WORD')?.keepable).toBe(false);
    expect(byWord('PASS_VALUE')?.keepable).toBe(false);
    expect(byWord('HIDDEN_VALUE')?.keepable).toBe(false);
  });
});
