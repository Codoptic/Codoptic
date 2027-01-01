/**
 * The designs as Cmd+K commands: each opens its design. Pure, so the list can be tested without the palette. Two designs with the
 * same name are told apart by their board count and when they were last edited, which the palette shows under the name.
 */
import type { PaletteCommand } from '@/components/command-palette/CommandPaletteProvider';
import { editedWords } from './homeModel';

export interface DesignCommandInput {
  id: string;
  title: string;
  boards: number;
  updatedAt: number;
}

export const DESIGN_COMMAND_LIMIT = 50;

/** The line under a design's name in the palette, such as "2 boards · edited today". */
export function designDetail(d: Pick<DesignCommandInput, 'boards' | 'updatedAt'>, now: number): string {
  return `${d.boards} ${d.boards === 1 ? 'board' : 'boards'} · ${editedWords(d.updatedAt, now)}`;
}

/** One command per design, with its title and board count as the words to match. Titles are shown as written, never run as code. */
export function designCommands(designs: readonly DesignCommandInput[], open: (href: string) => void, now: number = Date.now()): PaletteCommand[] {
  return designs.slice(0, DESIGN_COMMAND_LIMIT).map((d) => {
    const title = d.title.trim() || 'Untitled design';
    // The detail is typed here, not in the palette type, so this compiles before the palette adds the field.
    const command: PaletteCommand & { detail: string } = {
      id: `design:${d.id}`,
      title: `Open ${title}`,
      detail: designDetail(d, now),
      group: 'Designs',
      keywords: [title, 'design', 'codesign', `${d.boards} boards`],
      run: () => open(`/codesign/${encodeURIComponent(d.id)}`),
    };
    return command;
  });
}
