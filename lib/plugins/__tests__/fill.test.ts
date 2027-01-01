import { describe, expect, it } from 'vitest';
import { CATALOGUE, catalogueApp } from '../catalogue';
import { fillAsks } from '../fill';

const shop = () => catalogueApp('shopify-customer')!;
const fs = () => catalogueApp('filesystem')!;
const kibana = () => catalogueApp('elastic-agent-builder')!;
const databricks = () => catalogueApp('databricks-managed')!;

describe('filling an app’s asks', () => {
  it('a folder is the full path of a folder that exists; a program gets it as one argument', () => {
    const ok = fillAsks(fs(), { folder: '/Users/someone/Projects/site' });
    expect(ok).toEqual({ ok: true, command: { program: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem@2.6.0', '/Users/someone/Projects/site'] } });
  });
  it('a folder left out, relative, or with ".." is refused in words', () => {
    expect(fillAsks(fs(), {})).toEqual({ ok: false, says: 'Type folder the app may use first.' });
    expect(fillAsks(fs(), { folder: 'Projects/site' })).toMatchObject({ ok: false });
    expect(fillAsks(fs(), { folder: '/Users/x/../y' })).toMatchObject({ ok: false });
    expect(fillAsks(fs(), { folder: '/Users/x/a\0b' })).toMatchObject({ ok: false });
  });
  it('a shop address is filled into the one https address', () => {
    expect(fillAsks(shop(), { shopDomain: 'Your-Shop.myshopify.com' })).toEqual({ ok: true, url: 'https://your-shop.myshopify.com/customer/api/mcp' });
  });
  it.each([
    'shop.example/@other.example',
    'shop.example/evil',
    'user@shop.example',
    'shop.example#x',
    'shop.example?x=1',
    'shop.example:8443',
    'shop .example',
    'https://shop.example',
    '..',
    'a..b',
    'shop..example',
    '',
    '   ',
  ])('refuses %j, in words, and never starts', (value) => {
    const outcome = fillAsks(shop(), { shopDomain: value });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.says.length).toBeGreaterThan(10);
  });
  it('Databricks takes its workspace address and a name; a name with a slash is refused', () => {
    expect(fillAsks(databricks(), { workspace: 'adb-1.2.azuredatabricks.net', name: 'my-space' })).toEqual({ ok: true, url: 'https://adb-1.2.azuredatabricks.net/ai-gateway/mcp-services/my-space' });
    expect(fillAsks(databricks(), { workspace: 'adb-1.2.azuredatabricks.net', name: 'a/b' })).toMatchObject({ ok: false });
    expect(fillAsks(databricks(), { workspace: 'adb-1.2.azuredatabricks.net', name: '..' })).toMatchObject({ ok: false });
  });
  it('Elastic takes the Kibana address and gives the agent builder path on it', () => {
    expect(fillAsks(kibana(), { kibana: 'my.kb.example.com' })).toEqual({ ok: true, url: 'https://my.kb.example.com/api/agent_builder/mcp' });
  });
  it('an app with asks that is filled is never left with a brace or angle bracket', () => {
    for (const app of CATALOGUE.filter((item) => item.asks?.length)) {
      const values = Object.fromEntries((app.asks ?? []).map((ask) => [ask.key, ask.kind === 'folder' ? '/tmp/x' : ask.example]));
      const outcome = fillAsks(app, values);
      expect(outcome.ok, app.id).toBe(true);
      if (outcome.ok) expect(outcome.url ?? outcome.command?.args.join(" ") ?? "", app.id).not.toMatch(/[{}<>]/);
    }
  });
});

describe('a seeded random mix of values', () => {
  // A small seeded generator, so a failure can be replayed with the same seed.
  const rng = (seed: number) => () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const pieces = ['a', 'shop', '.', '..', '/', '@', ':', '#', '?', ' ', '%', '\\', 'example', '-', '_', 'https://', '{', '}', '<', '>', '\0', '0', 'x.y'];
  it('whenever a value is accepted, the address keeps the typed host and https', () => {
    let accepted = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const next = rng(seed);
      const length = 1 + Math.floor(next() * 8);
      let value = '';
      for (let i = 0; i < length; i++) value += pieces[Math.floor(next() * pieces.length)];
      const outcome = fillAsks(shop(), { shopDomain: value });
      if (!outcome.ok) continue;
      accepted += 1;
      const url = new URL(outcome.url!);
      expect(url.protocol, `seed ${seed} ${JSON.stringify(value)}`).toBe('https:');
      expect(url.hostname, `seed ${seed} ${JSON.stringify(value)}`).toBe(value.toLowerCase());
      expect(url.pathname).toBe('/customer/api/mcp');
      expect(url.search + url.hash + url.username + url.password).toBe('');
    }
    expect(accepted).toBeGreaterThan(0);
  });
});

describe('the card says what an app needs before it starts', () => {
  it('marks the three address apps and the folder app', async () => {
    const { needMark } = await import('../view');
    expect(needMark(catalogueApp('shopify-customer')!)).toBe('Needs your address');
    expect(needMark(catalogueApp('databricks-managed')!)).toBe('Needs your address');
    expect(needMark(catalogueApp('elastic-agent-builder')!)).toBe('Needs your address');
    expect(needMark(catalogueApp('filesystem')!)).toBe('Needs a folder');
  });
});
