/** The designs as Cmd+K commands: each opens its design. Pure, so the list can be tested without the palette. */
import type { PaletteCommand } from '@/components/command-palette/CommandPaletteProvider';
import { editedWords } from './homeModel';

export interface DesignCommandInput {
  id: string;
  title: string;
  boards: number;
  /** When it was last changed, in ms. Shown so designs with the same name can be told apart. */
  updatedAt?: number;
}

export const DESIGN_COMMAND_LIMIT = 50;

/** One command per design, with its title and board count as the words to match. Titles are shown as written, never run as code. */
export function designCommands(designs: readonly DesignCommandInput[], open: (href: string) => void, now: number = Date.now()): PaletteCommand[] {
  return designs.slice(0, DESIGN_COMMAND_LIMIT).map((d) => {
    const title = d.title.trim() || 'Untitled design';
    const boards = `${d.boards} ${d.boards === 1 ? 'board' : 'boards'}`;
    return {
      id: `design:${d.id}`,
      title: `Open ${title}`,
      group: 'Designs',
      detail: d.updatedAt === undefined ? boards : `${boards} · ${editedWords(d.updatedAt, now)}`,
      keywords: [title, 'design', 'codesign', `${d.boards} boards`],
      run: () => open(`/codesign/${encodeURIComponent(d.id)}`),
    };
  });
}
