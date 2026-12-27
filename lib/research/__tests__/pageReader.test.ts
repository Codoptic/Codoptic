import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { htmlToPage, PageBlocked, readPlainPage, robotsAllows } from '../pageReader';

/** Answers by address. Unlisted addresses fail the test, so no real network is used. */
function site(pages: Record<string, () => Response>) {
  const asked: string[] = [];
  const get = async (url: string) => {
    asked.push(url);
    const make = pages[url];
    if (!make) throw new Error(`unexpected fetch ${url}`);
    return make();
  };
  return { asked, read: (url: string) => readPlainPage(url, undefined, get) };
}

const html = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
const NO_ROBOTS = { 'https://a.test/robots.txt': () => new Response('', { status: 404 }) };

describe('robots.txt', () => {
  it('refuses a path that a rule for every agent disallows, and allows the rest', () => {
    const robots = 'User-agent: *\nDisallow: /private\n';
    expect(robotsAllows(robots, '/private/notes')).toBe(false);
    expect(robotsAllows(robots, '/public/notes')).toBe(true);
  });

  it('lets a longer Allow rule override a shorter Disallow, and reads only the rules for this agent', () => {
    expect(robotsAllows('User-agent: *\nDisallow: /docs\nAllow: /docs/public\n', '/docs/public/a')).toBe(true);
    expect(robotsAllows('User-agent: *\nDisallow: /*.pdf$\n', '/a/b.pdf')).toBe(false);
    expect(robotsAllows('User-agent: *\nDisallow: /*.pdf$\n', '/a/b.pdf?x')).toBe(true);
    expect(robotsAllows('User-agent: Otherbot\nDisallow: /\n', '/anything')).toBe(true);
  });
});

describe('plain page reader', () => {
  it('does not read a page that robots.txt disallows, and says so', async () => {
    const { asked, read } = site({ 'https://a.test/robots.txt': () => new Response('User-agent: *\nDisallow: /', { status: 200 }) });
    await expect(read('https://a.test/page')).rejects.toBeInstanceOf(PageBlocked);
    expect(asked).not.toContain('https://a.test/page');
  });

  it('treats a 403 as blocked and does not work around it', async () => {
    const { read } = site({ ...NO_ROBOTS, 'https://a.test/page': () => new Response('Forbidden', { status: 403 }) });
    await expect(read('https://a.test/page')).rejects.toBeInstanceOf(PageBlocked);
  });

  it.each(['http://127.0.0.1/secret', 'http://192.168.1.1/', 'http://169.254.169.254/latest/meta-data'])('never asks for %s when a page redirects there', async (to) => {
    const { asked, read } = site({ ...NO_ROBOTS, 'https://a.test/page': () => new Response(null, { status: 302, headers: { location: to } }) });
    await expect(read('https://a.test/page')).rejects.toThrow();
    expect(asked).toEqual(['https://a.test/robots.txt', 'https://a.test/page']);
  });

  it('refuses a name that resolves to this computer, before any request leaves', async () => {
    await expect(readPlainPage('http://localhost.localdomain/')).rejects.toThrow();
  });

  it('asks the robots.txt of the site a redirect leads to', async () => {
    const { read } = site({ ...NO_ROBOTS, 'https://a.test/page': () => new Response(null, { status: 301, headers: { location: 'https://b.test/new' } }), 'https://b.test/robots.txt': () => new Response('User-agent: *\nDisallow: /new') });
    await expect(read('https://a.test/page')).rejects.toBeInstanceOf(PageBlocked);
  });

  it('gives up on a page that redirects for ever', async () => {
    const { read } = site({ ...NO_ROBOTS, 'https://a.test/page': () => new Response(null, { status: 302, headers: { location: '/page' } }) });
    await expect(read('https://a.test/page')).rejects.toThrow('too many times');
  });

  it('reads the title, the date and the visible text, packed or not', async () => {
    const page = '<html><head><title>Latency &amp; you</title><meta property="article:published_time" content="2026-03-02T10:00:00Z"><script>var x = "<p>1</p>";</script></head><body><h1>Latency</h1><p>Latency fell 40%, a < b &#x41;&#99999999;.</p></body></html>';
    const { read } = site({ ...NO_ROBOTS, 'https://a.test/page': () => html(page), 'https://a.test/packed': () => new Response(gzipSync(page), { headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' } }) });
    const plain = await read('https://a.test/page');
    expect(plain).toEqual({ title: 'Latency & you', date: '2026-03-02', text: 'Latency\nLatency fell 40%, a < b A&#99999999;.' });
    expect(await read('https://a.test/packed')).toEqual(plain);
  });

  it('keeps the date of a page without one as null', () => {
    expect(htmlToPage('<p>Plain words</p>').date).toBeNull();
  });

  it('is quick on pages and rules made to be slow', () => {
    const from = performance.now();
    for (const piece of ['<script', '<script>', '<!--', '<title>', '<', '<meta name="a" ', '<p ']) htmlToPage(piece.repeat(Math.floor(2_000_000 / piece.length)));
    robotsAllows(`User-agent: *\nDisallow: /${'*a'.repeat(2_000)}b`, `/${'a'.repeat(5_000)}`);
    expect(performance.now() - from).toBeLessThan(5_000);
  });
});
