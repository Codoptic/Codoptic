import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { BRIDGE_SOURCE, CHECK_SOURCE } from '../bridge';
import { BRIDGE_HASH, checkFrameMessage, checkHostMessage, PREVIEW_CSP, previewDocument } from '../preview';
import { newDesign } from '../template';
import type { Design } from '../types';

function design(): Design {
  const d = newDesign('d1', 'Preview', 'screen', 1);
  d.tokens.push({ name: 'bad-token', value: 'url(https://x.test/a.png)', kind: 'other' });
  d.boards[0]!.root.children.push({
    id: 'buy',
    tag: 'button',
    style: { color: 'var(--colour-accent)' },
    children: [{ text: 'Buy </script><b>now</b>' }],
    interactions: [{ on: 'press', do: 'set', state: 'tab', value: '</script>' }],
  });
  d.states = { tab: '</script>' };
  return d;
}

const doc = () => previewDocument(design(), 'board-1');

describe('the preview document', () => {
  it('allows exactly the bridge script, by its hash', () => {
    const scriptText = /<script>([\s\S]*?)<\/script>/.exec(doc())![1];
    expect(scriptText).toBe(BRIDGE_SOURCE);
    const hash = createHash('sha256').update(scriptText!, 'utf8').digest('base64');
    expect(PREVIEW_CSP).toContain(`'sha256-${hash}'`);
    expect(BRIDGE_HASH).toBe(`sha256-${hash}`);
  });

  it('has no network: no connections, frames, objects, base or form targets, and no eval', () => {
    expect(PREVIEW_CSP).toContain("default-src 'none'");
    expect(PREVIEW_CSP).toContain("connect-src 'none'");
    expect(PREVIEW_CSP).toContain("frame-src 'none'");
    expect(PREVIEW_CSP).toContain("form-action 'none'");
    expect(PREVIEW_CSP).not.toMatch(/unsafe-eval|https?:|\*/);
  });

  it('holds no outside address and no external script', () => {
    const out = doc();
    expect(out).not.toMatch(/https?:\/\//);
    expect(out).not.toMatch(/<script src=/i);
    expect(out).not.toMatch(/<link /i);
  });

  it('keeps a hostile state or words from closing the script or adding markup', () => {
    const out = doc();
    const jsonBody = /<script type="application\/json" id="cdx-play">([\s\S]*?)<\/script>/.exec(out)![1]!;
    expect(jsonBody).not.toMatch(/<\/?script|<b>/i);
    expect(JSON.parse(jsonBody).states.tab).toBe('</script>');
    expect(BRIDGE_SOURCE).not.toMatch(/<\/script|<!--/);
    expect(out.match(/<script/g)).toHaveLength(2);
  });

  it('turns a token that holds an outside address into nothing', () => {
    expect(doc()).not.toContain('--bad-token');
    expect(doc()).toContain('--colour-accent: #1f3fe0;');
  });

  it('uses export data addresses, and leaves out blob and outside addresses (the frame cannot load them)', () => {
    const d = design();
    d.boards[0]!.root.children.push({ id: 'pic', tag: 'img', style: {}, attrs: { src: 'asset:logo1' }, children: [] });
    const good = previewDocument(d, 'board-1', { assets: { logo1: 'data:image/png;base64,AAAA' } });
    expect(good).toContain('src="data:image/png;base64,AAAA"');
    expect(good).toContain('data-asset="logo1"');
    expect(good).toContain('--asset-logo1: url("data:image/png;base64,AAAA");');
    const breaking = previewDocument(d, 'board-1', { assets: { logo1: 'data:image/png;base64,AA"); } </style><script>alert(1)</script>' } });
    expect(breaking).not.toContain('alert(1)');
    const blobbed = previewDocument(d, 'board-1', { assets: { logo1: 'blob:https://x.test/abc' } });
    expect(blobbed).not.toContain('x.test');
    expect(blobbed).not.toContain('src="asset:');
    expect(blobbed).toContain('data-asset="logo1"');
    expect(blobbed).toContain('--asset-logo1: linear-gradient(#eef0f4, #eef0f4);');
  });

  it('hides hidden elements even when their own style says display', () => {
    expect(doc()).toContain('[hidden] { display: none !important; }');
  });

  it('refuses a board that is not in the design', () => {
    expect(() => previewDocument(design(), 'nope')).toThrow(/no board/);
  });
});

/** Cases both the bridge and the host must agree on. `frame` messages are sent by the frame, `host` ones by the host. */
const CASES: Array<[string, 'frame' | 'host', unknown, boolean]> = [
  ['frame ready', 'frame', { v: 1, type: 'ready' }, true],
  ['frame ready with a extra field', 'frame', { v: 1, type: 'ready', extra: 1 }, false],
  ['frame wrong version', 'frame', { v: 2, type: 'ready' }, false],
  ['frame under with null id', 'frame', { v: 1, type: 'under', seq: 1, id: null }, true],
  ['frame under with bad id', 'frame', { v: 1, type: 'under', seq: 1, id: '<img>' }, false],
  ['frame press go', 'frame', { v: 1, type: 'press', id: 'buy', do: 'go', board: 'board-2' }, true],
  ['frame press unknown action', 'frame', { v: 1, type: 'press', id: 'buy', do: 'eval' }, false],
  ['frame press open with a long href', 'frame', { v: 1, type: 'press', id: 'buy', do: 'open', href: 'x'.repeat(300) }, false],
  ['frame boxes', 'frame', { v: 1, type: 'boxes', board: 'board-1', revision: 3, boxes: { buy: { x: 1, y: 2, w: 3, h: 4, scrollW: 3, scrollH: 4 } } }, true],
  ['frame boxes with a NaN size', 'frame', { v: 1, type: 'boxes', board: 'board-1', revision: 3, boxes: { buy: { x: NaN, y: 0, w: 1, h: 1, scrollW: 1, scrollH: 1 } } }, false],
  ['frame boxes with a huge number', 'frame', { v: 1, type: 'boxes', board: 'board-1', revision: 3, boxes: { buy: { x: 1e9, y: 0, w: 1, h: 1, scrollW: 1, scrollH: 1 } } }, false],
  ['frame boxes with a bad id key', 'frame', { v: 1, type: 'boxes', board: 'board-1', revision: 3, boxes: { '../x': { x: 0, y: 0, w: 1, h: 1, scrollW: 1, scrollH: 1 } } }, false],
  ['frame boxes with too many', 'frame', { v: 1, type: 'boxes', board: 'board-1', revision: 3, boxes: Object.fromEntries(Array.from({ length: 5001 }, (_, i) => [`b${i}`, { x: 0, y: 0, w: 1, h: 1, scrollW: 1, scrollH: 1 }])) }, false],
  ['frame sends a host type', 'frame', { v: 1, type: 'set', id: 'buy' }, false],
  ['host init', 'host', { v: 1, type: 'init' }, true],
  ['host set with words and a style', 'host', { v: 1, type: 'set', id: 'buy', text: 'Hi', style: { color: 'red' } }, true],
  ['host set with a url style', 'host', { v: 1, type: 'set', id: 'buy', style: { background: 'url(https://x.test/a)' } }, false],
  ['host set with a bad style name', 'host', { v: 1, type: 'set', id: 'buy', style: { 'Color; x': 'red' } }, false],
  ['host set with a script in words', 'host', { v: 1, type: 'set', id: 'buy', text: '<script>x()</script>' }, true],
  ['host set with an extra field', 'host', { v: 1, type: 'set', id: 'buy', html: '<b>x</b>' }, false],
  ['host point', 'host', { v: 1, type: 'point', seq: 2, x: 10, y: 20 }, true],
  ['host point with a string coordinate', 'host', { v: 1, type: 'point', seq: 2, x: '10', y: 20 }, false],
  ['host state', 'host', { v: 1, type: 'state', name: 'tab', value: 'prices' }, true],
  ['host state with a bad name', 'host', { v: 1, type: 'state', name: 'tab name', value: 'x' }, false],
  ['host play on', 'host', { v: 1, type: 'play', on: true }, true],
  ['host play with text instead of a flag', 'host', { v: 1, type: 'play', on: 'yes' }, false],
  ['not an object', 'host', 'set', false],
  ['null', 'frame', null, false],
  ['an array', 'frame', [], false],
];

describe('the bridge and the host check messages the same way', () => {
  const bridgeCheck = new Function(`${CHECK_SOURCE}\nreturn cdxCheck;`)() as (m: unknown, dir: string) => boolean;
  it.each(CASES)('%s', (_name, dir, message, accepted) => {
    expect(bridgeCheck(message, dir)).toBe(accepted);
    const host = dir === 'frame' ? checkFrameMessage(message) : checkHostMessage(message);
    expect(host !== null).toBe(accepted);
  });

  it('the bridge source compiles', () => {
    expect(() => new Function(BRIDGE_SOURCE)).not.toThrow();
  });
});
