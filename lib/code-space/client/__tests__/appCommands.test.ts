import { describe, expect, it } from 'vitest';
import { loopRequest, APP_COMMANDS, parseAppCommand } from '../appCommands';
import { filterCommands } from '../slashPicker';

describe('commands of the app', () => {
  it('reads a command and its words, also under its other names', () => {
    expect(parseAppCommand('/btw why that file?')).toEqual({ name: 'btw', rest: 'why that file?' });
    expect(parseAppCommand(' /subtasks ')).toEqual({ name: 'tasks', rest: '' });
    expect(parseAppCommand('/subtask check\nthe links')).toEqual({ name: 'subtask', rest: 'check\nthe links' });
  });

  it('leaves a path, an unknown name, a mention in a sentence and a name the person took to the agent', () => {
    for (const text of ['/etc/hosts', '/qa-tester look', 'explain /compact', '/btwx']) expect(parseAppCommand(text), text).toBeNull();
    expect(parseAppCommand('/init', ['init'])).toBeNull();
  });

  it('gives no name to two commands', () => {
    const names = APP_COMMANDS.flatMap((command) => [command.name, ...(command.aliases ?? [])]);
    expect(new Set(names).size).toBe(names.length);
  });

  it('is found in the picker by its other names', () => {
    expect(filterCommands(APP_COMMANDS, 'cost').map((command) => command.name)).toEqual(['usage']);
  });
});

it('turns /loop into a request with its pace, and asks when nothing is named', () => {
  expect(loopRequest('5m check the deploy')).toMatch(/^check the deploy\n\n.*every 5 minutes/);
  expect(loopRequest('1h look')).toMatch(/every 1 hour until[\s\S]*wait_for with minutes: 60 /);
  expect(loopRequest('20s look')).toContain('minutes: 1 ');
  expect(loopRequest('check the 5m candles')).toMatch(/^check the 5m candles\n\n.*at a pace that fits it/);
  for (const nothing of ['', '  ', '5m']) expect(loopRequest(nothing)).toBeNull();
});
