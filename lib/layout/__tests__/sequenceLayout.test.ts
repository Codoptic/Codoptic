import { describe, expect, it } from 'vitest';
import { compile } from '../../dsl/compiler';
import { layoutSequence } from '../sequenceLayout';
import { runLayout } from '../strategies';
import { sequenceMarkup } from '../../render/sequenceMarkup';
import { renderSvg } from '../../render/svgString';
import { ARROW_OPEN_ID } from '../../render/markers';

const source = `diagram: sequence
User [icon: user]
API [icon: server]
DB [icon: table]
User > API: GET /me
API > DB: select
API -- DB: row
API => DB: audit
API > API: check
note over API: checks token
alt cache miss
  API > DB: fetch
else
  API -- User: cached
end
`;

describe('sequence layout', () => {
  const diagram = compile(source);
  const layout = layoutSequence(diagram);
  const geometry = layout.sequence!;

  it('puts participants across the top, left to right, in declaration order', () => {
    const xs = diagram.sequence!.participants.map((id) => layout.nodes.get(id)!.x + layout.nodes.get(id)!.width / 2);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(new Set(xs).size).toBe(3);
    expect(geometry.lifelines.map((l) => l.id)).toEqual(['user', 'api', 'db']);
  });

  it('draws messages in the order written, each lower than the last', () => {
    const ys = geometry.messages.map((m) => m.y);
    expect(ys).toEqual([...ys].sort((a, b) => a - b));
    expect(geometry.messages.map((m) => m.label)).toEqual(['GET /me', 'select', 'row', 'audit', 'check', 'fetch', 'cached']);
  });

  it('runs a sync call from its caller to the callee, horizontally', () => {
    const first = geometry.messages[0]!;
    expect(first.fromX).toBeLessThan(first.toX);
    const reply = geometry.messages[2]!;
    expect(reply.from).toBe('db');
    expect(reply.to).toBe('api');
  });

  it('opens an activation bar on the callee from the call until its reply', () => {
    const dbBar = geometry.activations.find((a) => Math.abs(a.x - geometry.lifelines[2]!.x) < 12);
    expect(dbBar).toBeDefined();
    expect(dbBar!.top).toBeLessThan(dbBar!.bottom);
    expect(dbBar!.top).toBeLessThanOrEqual(geometry.messages[1]!.y);
    expect(dbBar!.bottom).toBeGreaterThanOrEqual(geometry.messages[2]!.y);
  });

  it('wraps the alt frame round its rows and puts the else divider inside it', () => {
    expect(geometry.frames).toHaveLength(1);
    const frame = geometry.frames[0]!;
    expect(frame.keyword).toBe('alt');
    expect(frame.label).toBe('cache miss');
    expect(frame.dividers).toHaveLength(1);
    const elseY = frame.dividers[0]!.y;
    const fetchY = geometry.messages[5]!.y;
    const cachedY = geometry.messages[6]!.y;
    expect(frame.y).toBeLessThan(fetchY);
    expect(fetchY).toBeLessThan(elseY);
    expect(elseY).toBeLessThan(cachedY);
    expect(frame.y + frame.height).toBeGreaterThan(cachedY);
  });

  it('starts the drawing at zero, with every part inside the bounding box', () => {
    expect(layout.bbox.x).toBe(0);
    expect(layout.bbox.y).toBe(0);
    for (const m of geometry.messages) {
      expect(Math.min(m.fromX, m.toX)).toBeGreaterThanOrEqual(0);
      expect(m.y).toBeLessThanOrEqual(layout.bbox.height);
    }
    for (const n of geometry.notes) expect(n.x).toBeGreaterThanOrEqual(0);
  });

  it('is used by the layout strategies whatever strategy is asked for', async () => {
    const result = await runLayout(diagram, 'layered');
    expect(result.sequence).toBeDefined();
  });
});

describe('sequence markup', () => {
  const diagram = compile(source);
  const layout = layoutSequence(diagram);

  it('draws a lifeline per participant and an arrow per message', () => {
    const markup = sequenceMarkup(diagram, layout);
    expect(markup.match(/data-kind="lifeline"/g)).toHaveLength(3);
    expect(markup.match(/data-kind="edge"/g)).toHaveLength(7);
  });

  it('uses an open arrow for replies and async messages, and a filled one for calls', () => {
    const markup = sequenceMarkup(diagram, layout);
    expect(markup).toContain(`data-message="async"`);
    expect(markup).toContain(`marker-end="url(#${ARROW_OPEN_ID})"`);
    expect(markup).toContain('stroke-dasharray="4 4"');
  });

  it('draws the frame, note and activation bars', () => {
    const markup = sequenceMarkup(diagram, layout);
    expect(markup).toContain('data-kind="frame"');
    expect(markup).toContain('data-kind="note"');
    expect(markup).toContain('data-kind="activation"');
    expect(markup).toContain('checks token');
  });

  it('appears in the SVG export', () => {
    const svg = renderSvg(diagram, layout);
    expect(svg).toContain('data-kind="lifeline"');
    expect(svg).toContain('data-message="sync"');
  });
});
