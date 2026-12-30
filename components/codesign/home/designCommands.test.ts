import { describe, expect, it, vi } from 'vitest';
import { DESIGN_COMMAND_LIMIT, designCommands } from './designCommands';

describe('design commands', () => {
  it('lists each design as a command that opens it', () => {
    const open = vi.fn();
    const commands = designCommands([{ id: 'abc123', title: 'Coffee pitch', boards: 3 }], open);
    expect(commands).toHaveLength(1);
    expect(commands[0]!.title).toBe('Open Coffee pitch');
    expect(commands[0]!.group).toBe('Designs');
    expect(commands[0]!.keywords).toContain('Coffee pitch');
    commands[0]!.run();
    expect(open).toHaveBeenCalledWith('/codesign/abc123');
  });

  it('names an untitled design plainly and keeps odd titles as text', () => {
    const commands = designCommands([{ id: 'x1', title: '   ', boards: 0 }, { id: 'x2', title: '<script>', boards: 1 }], () => undefined);
    expect(commands[0]!.title).toBe('Open Untitled design');
    expect(commands[1]!.title).toBe('Open <script>');
  });

  it('caps the list so a long archive does not flood the palette', () => {
    const many = Array.from({ length: DESIGN_COMMAND_LIMIT + 10 }, (_, i) => ({ id: `d${i}`, title: `Design ${i}`, boards: 1 }));
    expect(designCommands(many, () => undefined)).toHaveLength(DESIGN_COMMAND_LIMIT);
  });
});
