// @vitest-environment node
/** The agent's one clip tool: used only when the person asks for moving clips. */
import { describe, expect, it } from 'vitest';
import { runFilmTool, TOOL_SPECS, type FilmContext, type FilmPort } from '../../agent/tools';
import { project } from '../../__tests__/fixtures';
import type { Project } from '../../types';

const ctx: FilmContext = { shape: null, rate: 170 };

function portFor(p: Project, makeClips?: FilmPort['makeClips']): FilmPort {
  return {
    read: async () => p,
    create: async () => p,
    remove: async () => undefined,
    change: async () => ({ ok: false, why: 'invalid', error: 'no' }),
    makeStills: async () => ({ ok: true, ids: [] }),
    given: () => '',
    ...(makeClips ? { makeClips } : {}),
  };
}

describe('the make_clips tool', () => {
  it('is one short tool that takes an optional list of shot ids', () => {
    const spec = TOOL_SPECS.find((t) => t.name === 'make_clips');
    expect(spec).toBeDefined();
    expect(spec!.description.length).toBeLessThan(220);
    expect(Object.keys((spec!.inputSchema as { properties: object }).properties)).toEqual(['shots']);
  });

  it('makes clips for the shots asked for and says how many are being made', async () => {
    const seen: Array<string[] | undefined> = [];
    const port = portFor(project(), async (shots) => {
      seen.push(shots);
      return { ok: true, ids: ['j1', 'j2'] };
    });
    const out = await runFilmTool('make_clips', { shots: ['s1', 's2'] }, port, ctx);
    expect(seen).toEqual([['s1', 's2']]);
    expect(out.isError).toBeUndefined();
    expect(out.text).toBe('Making 2 clips. They appear as they are ready.');
  });

  it('with no shots named, the port picks the shots that have a picture', async () => {
    const seen: Array<string[] | undefined> = [];
    const port = portFor(project(), async (shots) => {
      seen.push(shots);
      return { ok: true, ids: ['j1'] };
    });
    const out = await runFilmTool('make_clips', {}, port, ctx);
    expect(seen).toEqual([undefined]);
    expect(out.text).toBe('Making 1 clip. They appear as they are ready.');
  });

  it("passes the plain line back when clips cannot be made now", async () => {
    const port = portFor(project(), async () => ({ ok: false, error: 'Make a real clip is not set up on this Mac yet. Set it up first, then ask again.' }));
    const out = await runFilmTool('make_clips', { shots: ['s1'] }, port, ctx);
    expect(out.isError).toBe(true);
    expect(out.text).toContain('not set up');
  });

  it('says plainly when this film has no way to make clips', async () => {
    const out = await runFilmTool('make_clips', { shots: ['s1'] }, portFor(project()), ctx);
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/clips/i);
  });

  it('names make_clips among the tools when a tool name is unknown', async () => {
    const out = await runFilmTool('nope', {}, portFor(project()), ctx);
    expect(out.text).toContain('make_clips');
  });
});
