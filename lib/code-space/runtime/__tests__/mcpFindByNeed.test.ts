import { describe, expect, it } from 'vitest';
import { rankMcpTools } from '../mcp/toolRank';
import { matchUnconnectedApps } from '../mcp/suggestApp';
import type { CatalogueApp } from '@/lib/plugins/types';

// Round six W6.4 (audit A3 F5, disproof D3 F5). Finding by need was word matching only: "send an email" found Slack's search tool through
// Slack's purpose word, "create a new issue" filled the page with create_* tools of unrelated apps, and "my calendar" found nothing.

const tools = [
  { name: 'mcp__gmail__send_email', description: 'Send an email.', server: 'gmail' },
  { name: 'mcp__gmail__list_emails', description: 'List emails in the inbox.', server: 'gmail' },
  { name: 'mcp__slack__send_message', description: 'Send a message to a channel.', server: 'slack' },
  { name: 'mcp__slack__search_messages', description: 'Search messages.', server: 'slack' },
  { name: 'mcp__google_calendar__list_events', description: 'List the events on a day.', server: 'google_calendar' },
  { name: 'mcp__google_calendar__create_event', description: 'Create an event.', server: 'google_calendar' },
  { name: 'mcp__jira__create_issue', description: 'Create an issue in a project.', server: 'jira' },
  { name: 'mcp__github__create_repository', description: 'Create a repository.', server: 'github' },
];
const apps = new Map([
  ['gmail', { name: 'Gmail', purpose: 'Read and send your email.' }],
  ['slack', { name: 'Slack', purpose: 'Search and send messages.' }],
  ['google_calendar', { name: 'Google Calendar', purpose: 'Look at and change your calendar.' }],
  ['jira', { name: 'Jira', purpose: 'Search and change issues.' }],
  ['github', { name: 'GitHub', purpose: 'Work with repositories.' }],
]);

describe('finding a tool by need', () => {
  it('"send an email" finds the send-email tool first, not the search tool of another app', () => {
    const ranked = rankMcpTools(tools, 'send an email to Sam', apps).map((tool) => tool.name);
    expect(ranked[0]).toBe('mcp__gmail__send_email');
    expect(ranked.indexOf('mcp__slack__search_messages')).toBeGreaterThan(ranked.indexOf('mcp__gmail__send_email'));
  });

  it('"what is on my calendar" finds the calendar app\'s tools', () => {
    const ranked = rankMcpTools(tools, 'what is on my calendar tomorrow', apps).map((tool) => tool.name);
    expect(ranked).toContain('mcp__google_calendar__list_events');
    expect(ranked[0]).toBe('mcp__google_calendar__list_events');
  });

  it('"create a new issue" ranks the issue tool first, not every create tool', () => {
    const ranked = rankMcpTools(tools, 'create a new issue', apps).map((tool) => tool.name);
    expect(ranked[0]).toBe('mcp__jira__create_issue');
    expect(ranked.indexOf('mcp__github__create_repository')).toBeGreaterThan(0);
  });
});

describe('suggesting an app by need', () => {
  const catalogue = ([
    { id: 'resend', name: 'Resend', purpose: 'Send and manage email.', category: 'Code and delivery' },
    { id: 'granola', name: 'Granola', purpose: 'Read your meeting notes.', category: 'Productivity' },
    { id: 'calendly', name: 'Calendly', purpose: 'Look at and manage bookings.', category: 'Productivity' },
    { id: 'dropbox', name: 'Dropbox', purpose: 'Find and work with your files.', category: 'Storage' },
    { id: 'neon', name: 'Neon', purpose: 'Manage Postgres projects.', category: 'Data' },
  ] as unknown) as CatalogueApp[];
  it.each([
    ['send an email to Sam', 'resend'],
    ['what is on my calendar tomorrow', 'calendly'],
    ['read my Drive files', 'dropbox'],
  ])('"%s" suggests the right kind of app', (need, id) => {
    expect(matchUnconnectedApps(need, new Set(), catalogue).map((app) => app.id)).toContain(id);
  });
});
