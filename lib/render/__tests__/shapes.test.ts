import { describe, expect, it } from 'vitest';
import { compile } from '../../dsl/compiler';
import { layout } from '../../layout/elk';
import { NODE_SHAPES, type NodeShape } from '../../ir/types';
import { containsPoint, fitEdgeEnd, fitRoutedEdge, ICON_SIZE, nodeMarkup, shapeSize } from '../shapes';
import { nodeLabelLayout } from '../../layout/measure';
import { paletteFor } from '../theme';
import { renderSvg } from '../svgString';
import { edgeEndStyle, UML_INHERIT_ID } from '../markers';

const box = { x: 0, y: 0, width: 120, height: 80 };
const centre = { x: 60, y: 40 };

describe('outline containment', () => {
  it('counts the centre as inside every shape, and a box corner as outside the round or pointed ones', () => {
    for (const shape of NODE_SHAPES) {
      expect(containsPoint(shape, box, centre), shape).toBe(true);
    }
    for (const shape of ['diamond', 'circle', 'hexagon', 'cloud'] as const) {
      expect(containsPoint(shape, box, { x: 3, y: 3 }), shape).toBe(false);
    }
  });

  it('keeps a diamond inside its vertices and out of its corners', () => {
    expect(containsPoint('diamond', box, { x: 60, y: 2 })).toBe(true);
    expect(containsPoint('diamond', box, { x: 10, y: 10 })).toBe(false);
  });

  it('keeps a circle round, so a point near a box corner is outside it', () => {
    expect(containsPoint('circle', box, { x: 2, y: 2 })).toBe(false);
    expect(containsPoint('circle', box, { x: 60, y: 2 })).toBe(true);
  });
});

describe('edge ends meet the outline', () => {
  it.each(['diamond', 'circle', 'hexagon', 'cloud', 'cylinder', 'queue', 'rounded'] as const)(
    '%s: an edge that reaches the box from the left stops on its outline',
    (shape) => {
      const end = { x: 0, y: 40 };
      const prev = { x: -100, y: 40 };
      const fitted = fitEdgeEnd(shape, box, end, prev);
      expect(fitted.x).toBeGreaterThanOrEqual(-0.01);
      // Inside the outline, and within a pixel of its boundary along the approach.
      expect(containsPoint(shape, box, fitted)).toBe(true);
      expect(containsPoint(shape, box, { x: fitted.x - 1.5, y: fitted.y })).toBe(false);
    },
  );

  it('stops a circle edge on the circle itself, not on the box', () => {
    // A square 80 wide: the circle has radius 40 about (40, 40). An end at the box corner (0, 0) reaches the circle
    // only at the diagonal, so the end is pulled to the outline along the line to the previous point.
    const square = { x: 0, y: 0, width: 80, height: 80 };
    const fitted = fitEdgeEnd('circle', square, { x: 0, y: 0 }, { x: -60, y: 0 });
    expect(Math.hypot(fitted.x - 40, fitted.y - 40)).toBeCloseTo(40, 0);
    expect(fitted.x).toBeGreaterThanOrEqual(-0.01);
  });

  it('meets a circle from the top at the top of the outline', () => {
    const square = { x: 0, y: 0, width: 80, height: 80 };
    const fitted = fitEdgeEnd('circle', square, { x: 40, y: 0 }, { x: 40, y: -60 });
    expect(fitted.y).toBeCloseTo(0, 0);
  });

  it('lands a diagonal approach on a hexagon on its slanted side', () => {
    const hex = { x: 0, y: 0, width: 120, height: 80 };
    const end = { x: 120, y: 0 };
    const prev = { x: 60, y: 40 };
    const fitted = fitEdgeEnd('hexagon', hex, end, prev);
    expect(containsPoint('hexagon', hex, fitted)).toBe(true);
    // A step a little further out along the approach leaves the hexagon.
    const out = { x: fitted.x + (end.x - prev.x) * 0.02, y: fitted.y + (end.y - prev.y) * 0.02 };
    expect(containsPoint('hexagon', hex, out)).toBe(false);
  });

  it('leaves a rectangle edge exactly as routed', () => {
    const routed = { path: 'M 0 40 L 10 40', points: [{ x: 0, y: 40 }, { x: 10, y: 40 }], labelPoint: { x: 5, y: 40 } };
    const same = fitRoutedEdge(routed, { shape: 'rect', box }, { shape: 'rect', box });
    expect(same).toBe(routed);
  });

  it('rewrites the path of a shaped end from the fitted points', () => {
    const routed = { path: 'M -100 40 L -10 40', points: [{ x: -100, y: 40 }, { x: -10, y: 40 }], labelPoint: { x: -50, y: 40 } };
    const fitted = fitRoutedEdge(routed, undefined, { shape: 'circle', box });
    expect(fitted.path).not.toBe(routed.path);
    expect(fitted.points[1]!.x).toBeCloseTo(0, 0);
    expect(fitted.path).toBe(`M -100 40 L ${fitted.points[1]!.x} ${fitted.points[1]!.y}`);
  });
});

describe('sizing and label placement', () => {
  it('sizes a diamond and a circle so the icon and label fit inside the outline', () => {
    for (const shape of ['diamond', 'circle'] as const) {
      for (const label of ['A', 'Valid', 'Is the request valid and signed?']) {
        const node = compile(`"${label}" [shape: ${shape}]`).nodes[0]!;
        const { width, height } = shapeSize(node);
        const layout = nodeLabelLayout(label);
        const w = ICON_SIZE + 6 + layout.textWidth;
        const h = Math.max(ICON_SIZE, layout.textHeight);
        const box = { x: 0, y: 0, width, height };
        for (const [x, y] of [[-w / 2, -h / 2], [w / 2, -h / 2], [-w / 2, h / 2], [w / 2, h / 2]]) {
          expect(containsPoint(shape, box, { x: width / 2 + x!, y: height / 2 + y! })).toBe(true);
        }
        if (shape === 'circle') expect(width).toBe(height);
      }
    }
  });

  it('does not blow a short label up into a huge shape', () => {
    expect(shapeSize(compile('Start [shape: circle]').nodes[0]!).width).toBeLessThan(110);
    expect(shapeSize(compile('Valid [shape: diamond]').nodes[0]!).width).toBeLessThan(160);
  });

  it('sizes a class box to its longest member and its member count', () => {
    const small = compile('A [shape: class]').nodes[0]!;
    const big = compile('A [shape: class, field: "- a: int", field: "- b: int", method: "+ run(): void"]').nodes[0]!;
    expect(shapeSize(big).height).toBeGreaterThan(shapeSize(small).height);
  });

  it('keeps a centred label inside a diamond', () => {
    const node = compile('Is valid? [shape: diamond]').nodes[0]!;
    const rect = { x: 0, y: 0, width: 200, height: 120 };
    const markup = nodeMarkup(node, rect, { palette: paletteFor(null), selected: false, selectionRing: '#000', color: null });
    const x = Number(/<text x="([\d.]+)"/.exec(markup)?.[1]);
    expect(x).toBeGreaterThan(rect.x + rect.width / 4);
    expect(x).toBeLessThan(rect.x + (rect.width * 3) / 4);
  });
});

describe('markup on the canvas and in the export', () => {
  it('draws each shape with its own outline', () => {
    const palette = paletteFor('teal');
    const rect = { x: 0, y: 0, width: 160, height: 90 };
    const shapesWithOutlines: NodeShape[] = ['cylinder', 'queue', 'document', 'cloud', 'diamond', 'hexagon', 'circle', 'actor'];
    for (const shape of shapesWithOutlines) {
      const node = compile(`N [shape: ${shape}]`).nodes[0]!;
      const markup = nodeMarkup(node, rect, { palette, selected: false, selectionRing: '#000', color: 'teal' });
      expect(markup, shape).toContain(`data-id="n"`);
      expect(markup, shape).toMatch(/<path /);
    }
  });

  it('writes the class compartments as text rows', () => {
    const node = compile('Dog [shape: class, field: "- name: string", method: "+ bark(): void"]').nodes[0]!;
    const size = shapeSize(node);
    const markup = nodeMarkup(node, { x: 0, y: 0, ...size }, { palette: paletteFor(null), selected: false, selectionRing: '#000', color: null });
    expect(markup).toContain('- name: string');
    expect(markup).toContain('+ bark(): void');
  });

  it('draws the shapes into the SVG export, and UML ends as markers', async () => {
    const diagram = compile(`Db [shape: cylinder]
Store [shape: document]
Dog [shape: class, field: "- name: string"]
Animal [shape: class]
Dog > Animal [relation: inheritance]
Db > Store`);
    const laid = await layout(diagram);
    const svg = renderSvg(diagram, laid);
    expect(svg).toContain('data-id="db"');
    expect(svg).toContain('data-id="store"');
    expect(svg).toContain(`marker-end="url(#${UML_INHERIT_ID})"`);
    expect(svg).toContain('- name: string');
  });

  it('makes room for lines and labels that run outside the boxes', async () => {
    const diagram = compile('Web\nAPI\nQueue\nWorker\nDatabase\nWeb > API: requests\nAPI > Queue: jobs\nQueue > Worker\nWorker > Database: writes\nAPI > Database: reads');
    const svg = renderSvg(diagram, await layout(diagram), { padding: 10 });
    const [x, y, width, height] = /viewBox="([^"]+)"/.exec(svg)![1]!.split(' ').map(Number) as [number, number, number, number];
    const labels = [...svg.matchAll(/data-kind="edge-label" transform="translate\(([-\d.]+), ([-\d.]+)\)">\s*<rect x="([-\d.]+)"/g)];
    expect(labels).toHaveLength(4);
    for (const [, cx, cy, left] of labels) {
      expect(Number(cx) + Number(left)).toBeGreaterThanOrEqual(x);
      expect(Number(cx) - Number(left)).toBeLessThanOrEqual(x + width);
      expect(Number(cy)).toBeGreaterThan(y);
      expect(Number(cy)).toBeLessThan(y + height);
    }
  });

  it('gives a dependency a dashed line with an open arrow', () => {
    expect(edgeEndStyle({ kind: 'fwd', relation: 'dependency' })).toMatchObject({ dash: '4 4' });
    expect(edgeEndStyle({ kind: 'fwd', relation: 'composition' }).markerEnd).toBeUndefined();
  });
});
