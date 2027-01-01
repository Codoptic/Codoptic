/** The designs as Cmd+K commands: each opens its design. Pure, so the list can be tested without the palette. */
import type { PaletteCommand } from '@/components/command-palette/CommandPaletteProvider';

export interface DesignCommandInput {
  id: string;
  title: string;
  boards: number;
}

export const DESIGN_COMMAND_LIMIT = 50;

/** One command per design, with its title and board count as the words to match. Titles are shown as written, never run as code. */
export function designCommands(designs: readonly DesignCommandInput[], open: (href: string) => void): PaletteCommand[] {
  return designs.slice(0, DESIGN_COMMAND_LIMIT).map((d) => {
    const title = d.title.trim() || 'Untitled design';
    return {
      id: `design:${d.id}`,
      title: `Open ${title}`,
      group: 'Designs',
      keywords: [title, 'design', 'codesign', `${d.boards} boards`],
      run: () => open(`/codesign/${encodeURIComponent(d.id)}`),
    };
  });
}
