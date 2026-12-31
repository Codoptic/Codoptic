import { describe, expect, it } from 'vitest';
import { applyOps } from '../../ops';
import type { ChangeRequest, ChangeResult, Design } from '../../types';
import { walkVisible } from '../../checks/context';
import { fillBoardTool } from '../layout-tools';
import { createToolPort } from '../port';
import { runTool, type ToolPort } from '../tools';

function portFor(given: string): ToolPort {
  let design = { format: 1, id: 'd1', title: 'Deck', revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], boards: [], notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {} } as unknown as Design;
  return { ...createToolPort({
    read: () => design,
    apply: (req: ChangeRequest): ChangeResult => {
      const out = applyOps(design, req.ops);
      if (!out.ok) return { ok: false, why: 'invalid', detail: out.detail, revision: design.revision };
      design = { ...out.design, revision: design.revision + 1 };
      return { ok: true, design, revision: design.revision } as unknown as ChangeResult;
    },
  }), given: () => given };
}
const names = (port: ToolPort) => port.read().boards.flatMap((b) => [...walkVisible(b.root)]).filter((v) => /^person_\d+_name$/.test(v.el.name ?? '')).map((v) => ({ id: v.el.id, text: v.el.children.map((c) => ('text' in c ? c.text : '')).join('') }));
const people = [{ value: 'Dana Okafor', label: 'Founder' }, { value: 'Elena Rostova', label: 'Engineer' }, { value: 'Marcus Thorne', label: 'Sales' }];
const team = { name: 'Team', layout: 'slide-team', content: { title: 'The team', kicker: 'Team', people } };

describe('people the person did not name', () => {
  it('are left as "Name" on a board added by itself, and cannot be filled in by a later edit', async () => {
    const port = portFor('A deck for Brightwell Labs. The founder is Dana Okafor. Cover the team.');
    const added = await fillBoardTool(team, port);
    expect(added.isError, added.text).toBeFalsy();
    const drawn = names(port);
    expect(drawn.map((n) => n.text)).toEqual(['Dana Okafor', 'Name', 'Name']);
    const board = port.read().boards[0]!.id;
    const refused = await runTool('change_elements', { board, changes: [{ id: drawn[1]!.id, text: 'Dr. Elena Rostova' }] }, port);
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('did not give the name "Dr. Elena Rostova"');
    expect(names(port)[1]!.text).toBe('Name');
    const given = await runTool('change_elements', { board, changes: [{ id: drawn[1]!.id, text: 'Dana Okafor' }] }, port);
    expect(given.isError, given.text).toBeFalsy();
  });
});
