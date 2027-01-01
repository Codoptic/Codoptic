import { describe, expect, it, vi } from 'vitest';
import { DESIGN_COMMAND_LIMIT, designCommands } from './designCommands';

const DAY = 86_400_000;
const NOW = Date.UTC(2027, 0, 10, 12);

describe('design commands', () => {
  it('lists each design as a command that opens it', () => {
    const open = vi.fn();
    const commands = designCommands([{ id: 'abc123', title: 'Coffee pitch', boards: 3, updatedAt: 0 }], open);
    expect(commands).toHaveLength(1);
    expect(commands[0]!.title).toBe('Open Coffee pitch');
    expect(commands[0]!.group).toBe('Designs');
    expect(commands[0]!.keywords).toContain('Coffee pitch');
    commands[0]!.run();
    expect(open).toHaveBeenCalledWith('/codesign/abc123');
  });

  it('names an untitled design plainly and keeps odd titles as text', () => {
    const commands = designCommands([{ id: 'x1', title: '   ', boards: 0, updatedAt: 0 }, { id: 'x2', title: '<script>', boards: 1, updatedAt: 0 }], () => undefined);
    expect(commands[0]!.title).toBe('Open Untitled design');
    expect(commands[1]!.title).toBe('Open <script>');
  });

  it('caps the list so a long archive does not flood the palette', () => {
    const many = Array.from({ length: DESIGN_COMMAND_LIMIT + 10 }, (_, i) => ({ id: `d${i}`, title: `Design ${i}`, boards: 1, updatedAt: 0 }));
    expect(designCommands(many, () => undefined)).toHaveLength(DESIGN_COMMAND_LIMIT);
  });

  it('tells two designs with the same name apart by their boards and when they were edited', () => {
    const commands = designCommands(
      [
        { id: 'first', title: 'Landing page', boards: 1, updatedAt: NOW - 3 * DAY },
        { id: 'second', title: 'Landing page', boards: 4, updatedAt: NOW - 1000 },
      ],
      () => undefined,
      NOW,
    );
    expect(commands[0]!.title).toBe(commands[1]!.title);
    expect(commands[0]!.id).not.toBe(commands[1]!.id);
    expect((commands[0] as { detail?: string }).detail).toBe('1 board · edited 3 days ago');
    expect((commands[1] as { detail?: string }).detail).toBe('4 boards · edited today');
  });
});
