import { describe, expect, it } from 'vitest';
import { newDesign } from '../../template';
import type { Design, DesignElement } from '../../types';
import { exportBoardSvg } from '../svg';

function boardWith(children: DesignElement[]): Design {
  const design = newDesign('0123456789abcdef', 'SVG geometry', 'screen', 0);
  design.boards[0]!.root.children = children;
  return design;
}

const box = (id: string, style: Record<string, string>, children: DesignElement[] = []): DesignElement => ({ id, tag: 'div', style, children });

describe('SVG keeps the board as drawn, measured with the transform taken off', () => {
  it('a 120 by 20 box turned 45 degrees is still 120 by 20, with its turn written as a matrix', async () => {
    const design = boardWith([box('turn', { width: '120px', height: '20px', 'background-color': 'rgb(10, 20, 30)', transform: 'rotate(45deg)' })]);
    const { svg } = await exportBoardSvg(design, design.boards[0]!.id, {});
    expect(svg).toContain('width="120" height="20"');
    expect(svg).not.toContain('width="99"');
    expect(svg).toMatch(/transform="matrix\(0\.707107 0\.707107 -0\.707107 0\.707107 /);
  }, 60_000);

  it('an opacity of 0.3 is written as opacity, not as a solid box', async () => {
    const design = boardWith([box('faint', { width: '80px', height: '40px', 'background-color': 'rgb(10, 20, 30)', opacity: '0.3' })]);
    const { svg } = await exportBoardSvg(design, design.boards[0]!.id, {});
    expect(svg).toContain('opacity="0.3"');
  }, 60_000);

  it('text in a box with opacity 0 is not in the file at all', async () => {
    const hidden: DesignElement = { id: 'ghost', tag: 'p', style: { opacity: '0', margin: '0' }, children: [{ text: 'GHOSTWORD' }] };
    const shown: DesignElement = { id: 'shown', tag: 'p', style: { margin: '0' }, children: [{ text: 'VISIBLEWORD' }] };
    const design = boardWith([hidden, shown]);
    const { svg } = await exportBoardSvg(design, design.boards[0]!.id, {});
    expect(svg).not.toContain('GHOSTWORD');
    expect(svg).toContain('VISIBLEWORD');
  }, 60_000);

  it('italic and underline are written on the text', async () => {
    const line: DesignElement = { id: 'line', tag: 'p', style: { margin: '0', 'font-style': 'italic', 'text-decoration': 'underline' }, children: [{ text: 'Slanted words' }] };
    const design = boardWith([line]);
    const { svg } = await exportBoardSvg(design, design.boards[0]!.id, {});
    expect(svg).toContain('font-style="italic"');
    expect(svg).toContain('text-decoration="underline"');
  }, 60_000);

  it('a box that hides its overflow is clipped in the file', async () => {
    const big = box('big', { width: '100px', height: '50px', overflow: 'hidden', 'background-color': 'rgb(1, 2, 3)' }, [box('wide', { width: '300px', height: '20px', 'background-color': 'rgb(9, 9, 9)' })]);
    const design = boardWith([big]);
    const { svg } = await exportBoardSvg(design, design.boards[0]!.id, {});
    expect(svg).toContain('<clipPath id="cd-clip-1">');
    expect(svg).toContain('clip-path="url(#cd-clip-1)"');
  }, 60_000);

  it('a frame of a box that hides its overflow is not cut by the overflow cut', async () => {
    const framed = box('framed', { width: '100px', height: '60px', overflow: 'hidden', 'border-width': '2px', 'border-style': 'solid', 'border-color': 'rgb(200, 0, 0)' }, [box('inner', { width: '300px', height: '20px', 'background-color': 'rgb(9, 9, 9)' })]);
    const design = boardWith([framed]);
    const { svg } = await exportBoardSvg(design, design.boards[0]!.id, {});
    // The frame is drawn, and the group that draws it has no clip: only the content inside the border is cut.
    const at = svg.indexOf('stroke="rgb(200, 0, 0)"');
    expect(at).toBeGreaterThan(-1);
    const opened = svg.lastIndexOf('<g ', at);
    const openTag = svg.slice(opened, svg.indexOf('>', opened));
    expect(openTag).not.toContain('clip-path');
  }, 60_000);

  it('a border of four equal sides is kept as a stroke with its width and colour', async () => {
    const framed = box('framed', { width: '100px', height: '60px', 'border-width': '2px', 'border-style': 'solid', 'border-color': 'rgb(200, 0, 0)' });
    const design = boardWith([framed]);
    const { svg } = await exportBoardSvg(design, design.boards[0]!.id, {});
    expect(svg).toContain('fill="none" stroke="rgb(200, 0, 0)" stroke-width="2"');
  }, 60_000);

  it('a single side is kept as a line', async () => {
    const underlined = box('rule', { width: '100px', height: '30px', 'border-bottom-width': '3px', 'border-bottom-style': 'solid', 'border-bottom-color': 'rgb(0, 0, 200)' });
    const design = boardWith([underlined]);
    const { svg } = await exportBoardSvg(design, design.boards[0]!.id, {});
    // The box is 30 px of content with a 3 px bottom border, so the rule is centred 1.5 px above the bottom edge of 33 px.
    expect(svg).toMatch(/<line x1="0" y1="31\.5" x2="100" y2="31\.5" stroke="rgb\(0, 0, 200\)" stroke-width="3"/);
  }, 60_000);

  it('a linear gradient is written as a gradient the file can hold', async () => {
    const fade = box('fade', { width: '100px', height: '50px', 'background-image': 'linear-gradient(rgb(255, 0, 0), rgb(0, 0, 255))' });
    const design = boardWith([fade]);
    const { svg, notes } = await exportBoardSvg(design, design.boards[0]!.id, {});
    expect(svg).toContain('<linearGradient id="cd-grad-1"');
    expect(svg).toContain('fill="url(#cd-grad-1)"');
    expect(notes.join(' ')).not.toContain('gradient was not kept');
  }, 60_000);

  it('an inline drawing keeps its paths with their fill', async () => {
    const icon: DesignElement = {
      id: 'icon',
      tag: 'svg',
      style: { width: '40px', height: '40px', color: 'rgb(0, 128, 0)' },
      attrs: { viewBox: '0 0 10 10' },
      children: [{ id: 'dot', tag: 'path', style: {}, attrs: { d: 'M0 0L10 0L10 10Z', fill: 'rgb(255, 0, 0)' }, children: [] }],
    };
    const design = boardWith([icon]);
    const { svg } = await exportBoardSvg(design, design.boards[0]!.id, {});
    expect(svg).toContain('<path');
    expect(svg).toContain('d="M0 0L10 0L10 10Z"');
    expect(svg).toContain('fill="rgb(255, 0, 0)"');
  }, 60_000);

  it('a right-to-left line keeps its full measured width, so its letters are not squeezed', async () => {
    const line: DesignElement = { id: 'rtl', tag: 'p', style: { margin: '0', 'font-size': '24px', direction: 'rtl', 'text-align': 'right' }, children: [{ text: 'مرحبا بكم في التصميم الجديد' }] };
    const design = boardWith([line]);
    const { svg } = await exportBoardSvg(design, design.boards[0]!.id, {});
    const length = Number(/textLength="([\d.]+)"/.exec(svg)?.[1] ?? 0);
    // The whole line at 24 px is well over 150 px wide; a line that measured only its first word is about 60 px.
    expect(length).toBeGreaterThan(150);
    expect(svg).toContain('direction="rtl"');
    // The line sits at the right of its box: the x is the right edge, and it runs leftwards from there.
    const x = Number(/<text x="([\d.-]+)"/.exec(svg)?.[1] ?? 0);
    expect(x).toBeGreaterThan(200);
  }, 60_000);

  it('a picture is kept with its fit: a cover picture is sliced, not stretched', async () => {
    const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    const photo: DesignElement = { id: 'photo', tag: 'img', style: { width: '40px', height: '40px', 'object-fit': 'cover' }, attrs: { src: 'asset:pic', alt: 'A dot' }, children: [] };
    const design = boardWith([photo]);
    const { svg } = await exportBoardSvg(design, design.boards[0]!.id, { pic: pixel });
    expect(svg).toContain('<image');
    expect(svg).toContain('preserveAspectRatio="xMidYMid slice"');
    expect(svg).toContain('href="data:image/png;base64,');
  }, 60_000);

  it('a drawing with a script or an event attribute is kept without them', async () => {
    const icon: DesignElement = {
      id: 'icon2',
      tag: 'svg',
      style: { width: '40px', height: '40px' },
      attrs: { viewBox: '0 0 10 10', onload: 'alert(1)' },
      children: [{ id: 'dot2', tag: 'rect', style: {}, attrs: { width: '5', height: '5', href: 'https://example.com/x.png' }, children: [] }],
    };
    const design = boardWith([icon]);
    const { svg } = await exportBoardSvg(design, design.boards[0]!.id, {});
    // The safe part of the drawing is kept, so the check cannot pass just because the drawing was dropped.
    expect(svg).toMatch(/<rect[^>]*width="5"[^>]*height="5"/);
    expect(svg).not.toContain('onload');
    expect(svg).not.toContain('example.com');
    expect(svg).not.toContain('<script');
  }, 60_000);
});
