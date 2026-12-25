// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const chatTurnWithTools = vi.fn(async () => ({ text: 'A page with one heading.' }));
vi.mock('@/lib/agent/providers', () => ({ chatTurnWithTools: (...args: unknown[]) => chatTurnWithTools(...(args as [])) }));

import type { BrowserDiagnostics } from '../browserController';
import { findingsFor, sameOriginFailures, type LayoutFacts } from '../screenCheck/pageFacts';
import { findDevCommand, findLocalOrigin, startDevServer } from '../screenCheck/devServer';
import { webTargetsFor } from '../screenCheck/webTargets';
import { describeScreenshot } from '../screenCheck/describeScreenshot';
import type { TerminalRunner } from '../terminalRunner';

const made: string[] = [];
async function tree(files: Record<string, string>): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'screen-tree-'));
  made.push(root);
  for (const [file, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), text);
  }
  return root;
}
afterEach(async () => {
  await Promise.all(made.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

const EMPTY: BrowserDiagnostics = { pageUrl: 'http://localhost:4000/', consoleEntries: [], networkErrors: [], responseErrors: [], pageErrors: [] };
const FINE: LayoutFacts = { viewport: 375, scrollWidth: 375, clientWidth: 375, overflowing: [], outside: [], brokenImages: [], blank: false };

describe('screen check findings', () => {
  it('reports nothing for a page that is fine', () => {
    expect(findingsFor({ route: '/', width: 375, origin: 'http://localhost:4000', diagnostics: EMPTY, layout: FINE })).toEqual([]);
  });

  it('names the page, the width, the element and the measurement for overflow', () => {
    const lines = findingsFor({
      route: '/about',
      width: 375,
      origin: 'http://localhost:4000',
      diagnostics: EMPTY,
      layout: { ...FINE, scrollWidth: 520, overflowing: [{ element: 'div.hero "Hero"', right: 520 }] },
    });
    expect(lines).toEqual(['FAILED /about at 375px: horizontal overflow: the page is 520px wide on a 375px screen. Widest element: div.hero "Hero" ends at 520px']);
  });

  it('reports console errors, uncaught exceptions and controls outside the screen, each as its own line', () => {
    const lines = findingsFor({
      route: '/pay',
      width: 1280,
      origin: 'http://localhost:4000',
      diagnostics: {
        ...EMPTY,
        consoleEntries: [
          { level: 'warning', text: 'slow' },
          { level: 'error', text: 'Checkout widget failed to load' },
        ],
        pageErrors: ['x is not defined'],
      },
      layout: { ...FINE, viewport: 1280, outside: [{ element: 'button "Pay"', left: 1300, right: 1400 }] },
    });
    expect(lines).toEqual([
      'FAILED /pay at 1280px: console error: Checkout widget failed to load',
      'FAILED /pay at 1280px: uncaught exception: x is not defined',
      'FAILED /pay at 1280px: control outside the screen: button "Pay" runs from 1300px to 1400px on a 1280px screen',
    ]);
  });

  it('reports a blank page and a broken image', () => {
    const lines = findingsFor({ route: '/', width: 375, origin: 'http://localhost:4000', diagnostics: EMPTY, layout: { ...FINE, blank: true, brokenImages: ['/logo.png'] } });
    expect(lines).toEqual(['FAILED / at 375px: blank page: the body has no text and no picture', 'FAILED / at 375px: broken image: /logo.png']);
  });

  it('counts a same-origin failure or error status, and ignores other origins, the favicon, sockets and aborted navigations', () => {
    const failures = sameOriginFailures(
      {
        ...EMPTY,
        networkErrors: [
          'GET http://localhost:4000/api/items net::ERR_CONNECTION_RESET',
          'GET https://cdn.example.com/x.js net::ERR_FAILED',
          'GET http://localhost:4000/favicon.ico net::ERR_FAILED',
          'GET ws://localhost:4000/_next/webpack-hmr net::ERR_FAILED',
          'GET http://localhost:4000/page net::ERR_ABORTED',
          'BLOCKED http://169.254.169.254/latest',
        ],
        responseErrors: ['500 GET http://localhost:4000/api/items', '404 GET http://localhost:4000/favicon.ico', '404 GET https://other.example.com/x'],
      },
      'http://localhost:4000',
    );
    expect(failures).toEqual(['GET http://localhost:4000/api/items net::ERR_CONNECTION_RESET', '500 GET http://localhost:4000/api/items']);
  });
});

describe('dev server', () => {
  it('reads the local address a server prints, with or without colour codes', () => {
    expect(findLocalOrigin('  VITE ready\n  Local:   http://localhost:5173/')).toBe('http://localhost:5173');
    expect(findLocalOrigin('\u001b[32mhttp://127.0.0.1:3001\u001b[39m')).toBe('http://127.0.0.1:3001');
    expect(findLocalOrigin('ready - started server on [::1]:8080, url: http://[::1]:8080')).toBe('http://[::1]:8080');
  });

  it('never takes a non-local address', () => {
    expect(findLocalOrigin('Network: http://192.168.1.20:3000/')).toBeNull();
    expect(findLocalOrigin('open https://example.com:443')).toBeNull();
  });

  it('finds the page server script, most likely first, and none when there is none', async () => {
    const root = await tree({ 'package.json': JSON.stringify({ scripts: { build: 'x', start: 'node s.js', preview: 'vite preview' } }) });
    const command = await findDevCommand(root);
    expect(command).toMatchObject({ command: 'npm', args: ['run', 'preview'], cwd: root });
    const none = await tree({ 'package.json': JSON.stringify({ scripts: { build: 'x' } }) });
    expect(await findDevCommand(none)).toBeNull();
  });

  it('returns the address, and stops the server by aborting its command', async () => {
    let aborted = false;
    const terminal = {
      runStreaming: (_command: unknown, _root: string, onChunk: (chunk: { chunk: string }) => void, signal: AbortSignal) =>
        new Promise((resolve) => {
          onChunk({ chunk: 'Local: http://localhost:4321/\n' });
          signal.addEventListener('abort', () => {
            aborted = true;
            resolve({ command: 'npm run dev', status: 'skipped', output: 'Command cancelled', durationMs: 1 });
          });
        }),
    } as unknown as TerminalRunner;
    const started = await startDevServer({ terminal, root: '/x', command: { kind: 'script', command: 'npm', args: ['run', 'dev'], reason: 'test' } });
    expect(started).toMatchObject({ ok: true, origin: 'http://localhost:4321' });
    if (started.ok) await started.stop();
    expect(aborted).toBe(true);
  });

  it('stops a server that never prints an address when the wait runs out, and says why', async () => {
    let aborted = false;
    const terminal = {
      runStreaming: (_c: unknown, _r: string, onChunk: (chunk: { chunk: string }) => void, signal: AbortSignal) =>
        new Promise((resolve) => {
          onChunk({ chunk: 'compiling\n' });
          signal.addEventListener('abort', () => {
            aborted = true;
            resolve({ command: 'x', status: 'skipped', output: 'compiling\nCommand cancelled after 1s', durationMs: 1 });
          });
        }),
    } as unknown as TerminalRunner;
    const started = await startDevServer({ terminal, root: '/x', command: { kind: 'script', command: 'npm', args: ['run', 'dev'], reason: 'test' }, readyMs: 30 });
    expect(started).toEqual({ ok: false, reason: 'the server did not print an address on localhost (compiling)' });
    expect(aborted).toBe(true);
  });

  it('reports a start command the approval rules stopped, rather than a server that failed', async () => {
    const terminal = {
      runStreaming: async () => ({ command: 'npm run dev', status: 'skipped', output: 'Command requires explicit approval: npm run dev', durationMs: 0 }),
    } as unknown as TerminalRunner;
    const started = await startDevServer({ terminal, root: '/x', command: { kind: 'script', command: 'npm', args: ['run', 'dev'], reason: 'test' }, readyMs: 1000 });
    expect(started).toEqual({ ok: false, reason: 'the start command was not run (Command requires explicit approval: npm run dev)' });
  });
});

describe('which pages a change reaches', () => {
  const nextApp = {
    'package.json': JSON.stringify({ dependencies: { next: '15.0.0', react: '19.0.0' } }),
    'app/layout.tsx': 'export default function Layout({ children }) { return children; }',
    'app/page.tsx': "import Hero from '../components/Hero';\nexport default function Page() { return <Hero />; }",
    'app/about/page.tsx': 'export default function About() { return null; }',
    'app/blog/[slug]/page.tsx': 'export default function Post() { return null; }',
    'components/Hero.tsx': 'export default function Hero() { return null; }',
    'lib/db.ts': 'export const db = {};',
    'app/api/items/route.ts': "import { db } from '../../../lib/db';\nexport async function GET() { return Response.json(db); }",
    'README.md': '# Readme',
    'server/api.py': 'print(1)',
  };

  it('checks the home page when a component that the home page renders changes', async () => {
    const root = await tree(nextApp);
    const targets = await webTargetsFor(root, ['components/Hero.tsx']);
    expect(targets).toMatchObject({ framework: 'next', routes: ['/'] });
  });

  it('opens the route a page-level change belongs to, and skips a dynamic route that has no concrete address', async () => {
    const root = await tree(nextApp);
    expect((await webTargetsFor(root, ['app/about/page.tsx']))?.routes).toEqual(['/about']);
    expect((await webTargetsFor(root, ['app/layout.tsx']))?.routes).toEqual(['/', '/about']);
  });

  it('does not check a change that no page renders: an API helper, prose or a server file', async () => {
    const root = await tree(nextApp);
    expect(await webTargetsFor(root, ['lib/db.ts'])).toBeNull();
    expect(await webTargetsFor(root, ['README.md'])).toBeNull();
    expect(await webTargetsFor(root, ['server/api.py'])).toBeNull();
  });

  it('checks the home page of a single-page app, since it has no page files to reach', async () => {
    const root = await tree({ 'package.json': JSON.stringify({ dependencies: { react: '19.0.0' } }), 'src/App.tsx': 'export {};', 'src/utils/format.ts': 'export {};' });
    expect(await webTargetsFor(root, ['src/utils/format.ts'])).toMatchObject({ framework: 'spa', routes: ['/'] });
  });

  it('routes a static site by its html files, and leaves public files alone', async () => {
    const root = await tree({
      'index.html': '<h1>Home</h1>',
      'about.html': '<h1>About</h1>',
      'docs/index.html': '<h1>Docs</h1>',
      'docs/guide.html': '<h1>Guide</h1>',
      'public/x.html': '<h1>Public</h1>',
    });
    expect((await webTargetsFor(root, ['about.html']))?.routes).toEqual(['/about.html']);
    expect((await webTargetsFor(root, ['docs/guide.html']))?.routes).toEqual(['/docs/guide.html']);
    expect(await webTargetsFor(root, ['public/x.html'])).toBeNull();
  });

  it('is not a web project without a framework, a package or an index page', async () => {
    const root = await tree({ 'tool.py': 'print(1)', 'page.tsx': 'export {};' });
    expect(await webTargetsFor(root, ['page.tsx'])).toBeNull();
  });
});

describe('describing a screenshot', () => {
  it('sends one picture through the provider in one message, and returns the text', async () => {
    chatTurnWithTools.mockClear();
    const root = await tree({ 'shot.png': 'PNGDATA' });
    const text = await describeScreenshot({
      session: { id: 'freerouter', model: 'fr-auto', apiKey: 'k' },
      shot: { path: path.join(root, 'shot.png'), route: '/about', width: 375 } as never,
    });
    expect(text).toBe('A page with one heading.');
    expect(chatTurnWithTools).toHaveBeenCalledTimes(1);
    const [, messages] = chatTurnWithTools.mock.calls[0] as unknown as [unknown, Array<{ images: Array<{ mediaType: string; data: string }>; content: string }>];
    expect(messages).toHaveLength(1);
    expect(messages[0]!.images).toEqual([{ mediaType: 'image/png', data: Buffer.from('PNGDATA').toString('base64') }]);
    expect(messages[0]!.content).toContain('/about at 375 px');
  });

  it('does not send a picture too large for a provider, and makes no call', async () => {
    chatTurnWithTools.mockClear();
    const root = await tree({ 'big.png': '' });
    await fs.writeFile(path.join(root, 'big.png'), Buffer.alloc(4 * 1024 * 1024));
    expect(await describeScreenshot({ session: { id: 'freerouter', model: 'fr-auto', apiKey: 'k' }, shot: { path: path.join(root, 'big.png'), route: '/', width: 1280 } as never })).toBeNull();
    expect(chatTurnWithTools).not.toHaveBeenCalled();
  });
});
