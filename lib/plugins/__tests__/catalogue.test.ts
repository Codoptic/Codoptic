import { describe, expect, it } from 'vitest';
import { remoteUrlProblem } from '@/lib/code-space/runtime/mcp/configFile';
import { CATALOGUE, catalogueApp } from '../catalogue';
import { CATEGORIES } from '../types';

describe('the app catalogue', () => {
  it('names each app once, in a form its tools can carry', () => {
    const ids = CATALOGUE.map((app) => app.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id, id).toMatch(/^[a-z][a-z0-9-]{0,23}$/);
  });
  it('gives every app one way to be reached: a secure address, or a program at an exact version', () => {
    for (const app of CATALOGUE) {
      expect(Boolean(app.url) !== Boolean(app.command), app.id).toBe(true);
      if (app.url && !app.asks) {
        const url = new URL(app.url);
        expect(url.protocol, app.id).toBe('https:');
        expect(remoteUrlProblem(url, 'user'), app.id).toBeNull();
      }
      if (app.command) expect(app.command.args.join(' '), app.id).toMatch(/@\d+\.\d+\.\d+(\s|$)/);
    }
  });
  it('says what each app does and offers something to try, in short plain words', () => {
    for (const app of CATALOGUE) {
      expect(CATEGORIES, app.id).toContain(app.category);
      expect(app.purpose.length, app.id).toBeLessThanOrEqual(70);
      expect(app.purpose, app.id).toMatch(/\.$/);
      expect(app.tries.length, app.id).toBeGreaterThanOrEqual(2);
      expect(app.docs, app.id).toMatch(/^https:\/\//);
    }
    expect(CATALOGUE.filter((app) => app.popular).length).toBeGreaterThan(8);
  });
});

describe('the apps checked on 1 January 2027', () => {
  const expected: Record<string, string> = {
    elevenlabs: 'browser', mapbox: 'browser', 'mapbox-docs': 'none', 'tomtom-maps': 'browser', 'tomorrow-io': 'browser', buffer: 'browser',
    'discord-docs': 'none', perplexity: 'browser', mailchimp: 'browser', greenhouse: 'own_client', booking: 'key', vidiq: 'browser',
    filesystem: 'none', 'chrome-devtools': 'none', playwright: 'none',
  };
  it('lists each checked app with the sign-in it really asks for', () => {
    for (const [id, signIn] of Object.entries(expected)) expect(catalogueApp(id)?.signIn, id).toBe(signIn);
  });
  it('leaves out the apps that did not answer as expected, and the templates', () => {
    for (const id of ['smartsheet', 'zoom', 'adobe-creativity', 'figma-desktop', 'docker-mcp-gateway']) {
      expect(catalogueApp(id), id).toBeUndefined();
    }
  });
  it('has no address with a part still to fill in, except those that ask the person for it', () => {
    for (const app of CATALOGUE.filter((item) => !item.asks?.length)) expect(app.url ?? '', app.id).not.toMatch(/[{}<>]/);
  });
  it('lists the three apps that need the person’s own address, with what to type', () => {
    for (const id of ['shopify-customer', 'databricks-managed', 'elastic-agent-builder']) {
      expect(catalogueApp(id)?.yourAddress, id).toBe(true);
      expect(catalogueApp(id)?.asks?.length, id).toBeGreaterThan(0);
    }
    expect(catalogueApp('filesystem')?.asks?.[0]?.kind).toBe('folder');
  });
  it('pins each local program to the version on the npm registry on 1 January 2027', () => {
    expect(catalogueApp('filesystem')?.command?.args.join(' ')).toContain('@modelcontextprotocol/server-filesystem@2.6.0');
    expect(catalogueApp('chrome-devtools')?.command?.args.join(' ')).toContain('chrome-devtools-mcp@1.17.0');
    expect(catalogueApp('playwright')?.command?.args.join(' ')).toContain('@playwright/mcp@0.0.88');
  });
});

describe('the apps already live on main', () => {
  // Every id on main's list must stay on the Plugins page. Ids are listed here so a change that drops one fails.
  const liveOnMain = [
  'ahrefs',
  'airtable',
  'amplitude',
  'asana',
  'atlassian',
  'auth0',
  'aws',
  'aws-knowledge',
  'azure',
  'box',
  'buildkite',
  'calendly',
  'canva',
  'circleci',
  'clerk',
  'clickhouse',
  'clickup',
  'cloudflare',
  'cloudflare-docs',
  'coda',
  'context7',
  'datadog',
  'deepwiki',
  'digitalocean',
  'docusign',
  'dropbox',
  'egnyte',
  'evernote',
  'exa',
  'figma',
  'firecrawl',
  'fireflies',
  'fly',
  'gamma',
  'github',
  'gitlab',
  'grafana',
  'granola',
  'heroku',
  'honeycomb',
  'hubspot',
  'huggingface',
  'intercom',
  'klaviyo',
  'linear',
  'lucid',
  'make',
  'mercury',
  'microsoft-learn',
  'miro',
  'mixpanel',
  'monday',
  'mongodb',
  'motherduck',
  'neon',
  'netlify',
  'newrelic',
  'notion',
  'otter',
  'pagerduty',
  'paypal',
  'planetscale',
  'posthog',
  'postman',
  'prisma',
  'pulumi',
  'railway',
  'ramp',
  'readwise',
  'render',
  'resend',
  'scholar-gateway',
  'semgrep',
  'semrush',
  'sentry',
  'slack',
  'square',
  'strava',
  'stripe',
  'supabase',
  'tavily',
  'todoist',
  'twilio-docs',
  'vercel',
  'webflow',
  'wix',
  'wordpress',
  'xero',
  'zapier',
  ];
  it('keeps every live app, including Supabase, Dropbox, Auth0, Clerk, MotherDuck and PagerDuty', () => {
    const missing = liveOnMain.filter((id) => !catalogueApp(id));
    expect(missing).toEqual([]);
  });
  it('asks for the person’s own client id for PagerDuty, where its metadata shows no self-registration', () => {
    expect(catalogueApp('pagerduty')?.signIn).toBe('own_client');
  });
});
