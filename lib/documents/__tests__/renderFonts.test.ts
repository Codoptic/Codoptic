import { describe, expect, it } from 'vitest';
import { fontConfigXml, FONT_FOLDERS } from '../render';

describe('render: LibreOffice sees the fonts installed on the Mac', () => {
  it('lists the Supplemental and user font folders and its own cache folder in the config it is given', () => {
    const xml = fontConfigXml(['/System/Library/Fonts', '/System/Library/Fonts/Supplemental'], '/tmp/profile/fc-cache');
    expect(xml).toContain('<dir>/System/Library/Fonts/Supplemental</dir>');
    expect(xml).toContain('<cachedir>/tmp/profile/fc-cache</cachedir>');
  });

  it('names the macOS font folders, including the Supplemental one where Georgia and Arial are kept', () => {
    expect(FONT_FOLDERS).toContain('/System/Library/Fonts/Supplemental');
    expect(FONT_FOLDERS.some((f) => f.endsWith('/Library/Fonts'))).toBe(true);
  });
});
