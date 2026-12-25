import { expect, it } from 'vitest';
import { describeToolCall } from '../agentTimeline';

const label = (name: string, input: Record<string, unknown>) => describeToolCall({ id: '1', name, input, status: 'completed' } as never).label;

it('says what the agent did in a browser or an app, in words', () => {
  expect(label('user_browser', { action: 'open', url: 'https://www.example.com/tea' })).toBe('Opened example.com/tea');
  expect(label('user_browser', { action: 'type', text: 'green tea' })).toBe('Type "green tea"');
  expect(label('user_browser', {})).toBe('Used the browser');
  expect(label('computer', { action: 'menu', app: 'Notes', path: 'File > New Note' })).toBe('Chose File > New Note in Notes');
});
