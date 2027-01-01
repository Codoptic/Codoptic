// @vitest-environment node
/**
 * V11 point 4: every text of a copy is judged by the picture, not only the texts the quick rules doubt. A word covered by a box
 * that no rule names is taken out; a word that shows is kept. Chromium draws the board, so this test needs Playwright's Chromium.
 */
import { describe, expect, it } from 'vitest';
import { removeHiddenText } from '@/lib/share/hiddenText';
import type { ShareSnapshot } from '@/lib/share/snapshot';

const HTML = `<div style="width:300px;height:160px;position:relative">
<p style="position:absolute;left:10px;top:10px;margin:0">SHOWN_WORD</p>
<div style="position:absolute;left:10px;top:50px;width:200px;height:60px">
<p style="position:absolute;left:0;top:0;margin:0">COVERED_WORD</p>
<div style="position:absolute;left:-10px;top:-10px;width:260px;height:80px;background:#ffffff;pointer-events:none"></div>
</div>
</div>`;

function snapshotOf(html: string): ShareSnapshot {
  return { format: 1, title: 'Every', revision: 1, createdAt: 0, css: '', boards: [{ id: 'b1', name: 'Board', kind: 'screen', w: 300, h: 160, html, play: {} }], states: [] };
}

describe('every text is judged by the picture', () => {
  it('takes out a word that a box covers, and keeps the word that shows', async () => {
    const checked = await removeHiddenText(snapshotOf(HTML));
    const copy = checked.snapshot.boards[0]!.html;
    expect(copy).not.toContain('COVERED_WORD');
    expect(copy).toContain('SHOWN_WORD');
    expect(checked.removedTexts.map((t) => t.text).join(' ')).toContain('COVERED_WORD');
  });
});
