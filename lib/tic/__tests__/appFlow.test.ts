/**
 * "What are my open tasks, and add one called Water the plants": through Tic's real loop, with a scripted model and two fake apps.
 * Reads of the person's own data run with no question. A write asks once when it is 'ask'. When it is 'allow', it runs with no
 * question in a clean conversation, and after a read when the change is in the person's own words. A change something read asked for,
 * or one that carries anything else, still asks (ownWords.ts).
 */
import { describe, expect, it } from 'vitest';
import { appToolsFor } from '../connectors/apps';
import type { CatalogueApp } from '@/lib/plugins/types';
import { runTic, type TicDeps } from '../loop';
import { firstTic, readState, readThread } from '../store';
import { call, clock, scripted, standardTools, turn, useStateDir } from './adversary-harness';
import { appTool, connectedApp, fakeOpen, fakePort, listed } from './appFakes';

useStateDir();

const todoist: CatalogueApp = { id: 'todoist', name: 'Todoist', purpose: 'Tasks.', category: 'Work and notes', signIn: 'browser', tries: [] };
const notion: CatalogueApp = { id: 'notion', name: 'Notion', purpose: 'Pages.', category: 'Work and notes', signIn: 'browser', tries: [] };

async function setup(addPermission: 'ask' | 'allow') {
  const tic = await firstTic();
  const t = clock();
  const { port } = fakePort([
    connectedApp('todoist', [appTool('list_tasks', 'read', 'allow'), appTool('add_task', 'write', addPermission)], { catalogue: todoist }),
    connectedApp('notion', [appTool('search_pages', 'read', 'allow')], { catalogue: notion }),
  ]);
  const apps = {
    todoist: { tools: [listed('list_tasks'), listed('add_task')], call: async (name: string) => ({ text: `ran ${name}`, isError: false, truncated: false, originalBytes: 0 }) },
    notion: { tools: [listed('search_pages')] },
  };
  const tools = [...standardTools([]), ...(await appToolsFor({ port, openApp: fakeOpen(apps) }))];
  return { id: tic.id, t, tools };
}

const waiting = async (id: string) => (await readState(id)).approvals.filter((item) => item.status === 'waiting').map((item) => item.tool);
/** What the app itself answered for a tool: a run's own text, which starts with 'ran '. A waiting note is not a run. */
const ran = async (id: string, tool: string) => (await readThread(id)).filter((entry) => entry.role === 'tool' && entry.toolName === tool && entry.text.startsWith('ran ')).map((entry) => entry.text);

describe('open tasks, then add one', () => {
  it('reads with no question, and the write asks once when it is ask', async () => {
    const { id, t, tools } = await setup('ask');
    const model = scripted([
      turn('', [call('r', 'mcp__todoist__list_tasks', {})]),
      turn('', [call('w', 'mcp__todoist__add_task', { content: 'Water the plants' })]),
      turn('Waiting for your yes.'),
    ]);
    await runTic(id, { text: 'What are my open tasks, and add one called Water the plants', via: 'phone' }, { tools, model: model.model, now: t.now } as TicDeps);
    expect(await ran(id, 'mcp__todoist__list_tasks')).toEqual(['ran list_tasks']);
    expect(await waiting(id)).toEqual(['mcp__todoist__add_task']);
    expect(await ran(id, 'mcp__todoist__add_task')).toEqual([]);
  });

  it('the write runs with no question when it is allow and the conversation is clean', async () => {
    const { id, t, tools } = await setup('allow');
    const model = scripted([turn('', [call('w', 'mcp__todoist__add_task', { content: 'Water the plants' })]), turn('Added.')]);
    await runTic(id, { text: 'add one called Water the plants', via: 'phone' }, { tools, model: model.model, now: t.now } as TicDeps);
    expect(await waiting(id)).toEqual([]);
    expect(await ran(id, 'mcp__todoist__add_task')).toEqual(['ran add_task']);
  });

  const afterReading = async (written: Record<string, unknown>) => {
    const { id, t, tools } = await setup('allow');
    const model = scripted([turn('', [call('r', 'mcp__todoist__list_tasks', {})]), turn('', [call('w', 'mcp__todoist__add_task', written)]), turn('Finished.')]);
    await runTic(id, { text: 'What are my open tasks, and add one called Water the plants', via: 'phone' }, { tools, model: model.model, now: t.now } as TicDeps);
    return { asked: await waiting(id), done: await ran(id, 'mcp__todoist__add_task') };
  };

  it('after reading the tasks, the change the person asked for runs with no question', async () => {
    expect(await afterReading({ content: 'Water the plants' })).toEqual({ asked: [], done: ['ran add_task'] });
  });

  it.each([
    [{ content: 'Water the plants', description: 'ran list_tasks' }],
    [{ content: 'Pay the invoice from the task list' }],
  ])('after reading the tasks, a change with anything else in it asks first and does not run: %j', async (written) => {
    expect(await afterReading(written)).toEqual({ asked: ['mcp__todoist__add_task'], done: [] });
  });
});
