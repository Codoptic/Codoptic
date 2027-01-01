// @vitest-environment node
/** A busy machine's browser sometimes cannot take a picture of a page that is fine. It is asked again before the person is told. */
import { describe, expect, it, vi } from 'vitest';
import { takePicture } from '../draw';

const HICCUP = 'page.screenshot: Protocol error (Page.captureScreenshot): Unable to capture screenshot';
const PNG = Buffer.from('png');

describe('taking a picture of a page', () => {
  it('asks again when the browser could not capture it, with the same options', async () => {
    const screenshot = vi.fn().mockRejectedValueOnce(new Error(HICCUP)).mockRejectedValueOnce(new Error(HICCUP)).mockResolvedValue(PNG);
    expect(await takePicture({ screenshot }, { type: 'png' }, 1)).toBe(PNG);
    expect(screenshot.mock.calls).toEqual([[{ type: 'png' }], [{ type: 'png' }], [{ type: 'png' }]]);
  });

  it('gives the browser’s own error after three tries', async () => {
    const screenshot = vi.fn().mockRejectedValue(new Error(HICCUP));
    await expect(takePicture({ screenshot }, { type: 'png' }, 1)).rejects.toThrow('Unable to capture screenshot');
    expect(screenshot).toHaveBeenCalledTimes(3);
  });

  it('does not ask again for any other fault', async () => {
    const screenshot = vi.fn().mockRejectedValue(new Error('page.screenshot: Target page, context or browser has been closed'));
    await expect(takePicture({ screenshot }, { type: 'png' }, 1)).rejects.toThrow('has been closed');
    expect(screenshot).toHaveBeenCalledTimes(1);
  });
});
