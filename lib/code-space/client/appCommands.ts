import type { SlashCommand } from './commandRequests';

/**
 * The commands of the app itself, under the names Claude Code gives them. They act on the page or the conversation and are
 * never sent to the agent as text, so they also work while it is busy. `/goal` and `/review` are read elsewhere.
 */
export type AppCommandName =
  | 'btw' | 'tasks' | 'agents' | 'subtask' | 'compact' | 'context' | 'usage' | 'clear' | 'resume' | 'rename' | 'branch' | 'rewind' | 'export' | 'copy'
  | 'diff' | 'plan' | 'init' | 'memory' | 'model' | 'thinking' | 'permissions' | 'mcp' | 'skills' | 'schedule' | 'config' | 'loop' | 'simplify' | 'stop' | 'help';

interface AppCommand extends SlashCommand {
  name: AppCommandName;
  aliases?: string[];
}

const command = (name: AppCommandName, description: string, more: { aliases?: string[]; argumentHint?: string } = {}): AppCommand => ({ name, description, origin: 'app', ...more });

export const APP_COMMANDS: readonly AppCommand[] = [
  command('btw', 'Ask on the side. The agent is not disturbed', { argumentHint: '<question>' }),
  command('tasks', 'What runs in the background: helpers, commands and other runs', { aliases: ['subtasks', 'bashes'] }),
  command('agents', 'Your helpers and what each is doing, with the other tasks'),
  command('subtask', 'Give a job to a background helper', { argumentHint: '<job>' }),
  command('compact', 'Shorten the conversation so there is room to go on', { argumentHint: '[what to keep]' }),
  command('context', 'How full the conversation is, and what fills it'),
  command('usage', 'Time, replies and tokens this run has used', { aliases: ['cost', 'stats'] }),
  command('clear', 'Start a new conversation. This one is kept', { aliases: ['new', 'reset'] }),
  command('resume', 'Go back to an earlier conversation', { aliases: ['continue'] }),
  command('rename', 'Name this conversation'),
  command('branch', 'New conversation from here. Files stay as they are', { aliases: ['fork'] }),
  command('rewind', 'Go back to your last message and edit it', { aliases: ['undo', 'checkpoint'] }),
  command('export', 'Save the conversation as Markdown', { argumentHint: '[file name]' }),
  command('copy', 'Copy the last answer, or an earlier one', { argumentHint: '[2 for the one before]' }),
  command('diff', 'Show what changed'),
  command('plan', 'Plan first, change nothing', { argumentHint: '[task]' }),
  command('init', 'Write the project instructions (AGENTS.md)'),
  command('memory', 'The instructions and notes the agent reads'),
  command('model', 'Choose the model'),
  command('thinking', 'Let the model think before each step', { argumentHint: '[on or off]' }),
  command('permissions', 'What the agent may do without asking', { aliases: ['allowed-tools'] }),
  command('mcp', 'Tool servers and plugins'),
  command('skills', 'Your skills, and the ones Claude has'),
  command('schedule', 'Runs that start by themselves', { aliases: ['routines'] }),
  command('loop', 'Do something again and again until you stop it', { argumentHint: '[5m] <what to do>' }),
  command('simplify', 'Tidy the changed code without changing what it does', { argumentHint: '[where]' }),
  command('config', 'Settings', { aliases: ['settings'] }),
  command('stop', 'Stop the agent'),
  command('help', 'Every command and what it does'),
];

/**
 * The app command a message is, or null. A project or personal command of the same name is the person's own choice, so `taken`
 * names win over these.
 */
export function parseAppCommand(message: string, taken: readonly string[] = []): { name: AppCommandName; rest: string } | null {
  const match = /^\/([a-z][a-z-]*)(?:\s+([\s\S]*))?$/.exec(message.trim());
  if (!match || taken.includes(match[1]!)) return null;
  const found = APP_COMMANDS.find((item) => item.name === match[1] || item.aliases?.includes(match[1]!));
  return found ? { name: found.name, rest: (match[2] ?? '').trim() } : null;
}

export const INIT_REQUEST = 'Read this project and write an AGENTS.md for it, or improve the one it has: how to build, test and run it, how it is organised, and the conventions its code follows. Keep it under 80 lines.';
export const subtaskRequest = (job: string) => `${job}\n\n(Give this to a background helper: spawn_subagent, background: true. Carry on meanwhile, and tell me what it found.)`;
export const simplifyRequest = (where: string) => `Review ${where || 'the code changed in this project and not committed yet'} for repetition, needless complexity and wasted work, then tidy it. Its behaviour must stay the same: run the tests before and after. If nothing is worth changing, say so.`;

const UNITS = { s: ['second', 1 / 60], m: ['minute', 1], h: ['hour', 60], d: ['day', 1440] } as const;

/** `/loop 5m check the deploy`: the request, or null when there is nothing to repeat. Without a time the agent chooses one. */
export function loopRequest(rest: string): string | null {
  const [, count, unit, job = ''] = /^(?:(\d{1,4})\s*([smhd])\s+)?([\s\S]*)$/.exec(rest.trim()) ?? [];
  if (!job.trim() || /^\d{1,4}\s*[smhd]$/.test(job.trim())) return null;
  const [name, minutes] = UNITS[(unit ?? 'm') as keyof typeof UNITS];
  const every = count ? `every ${count} ${name}${count === '1' ? '' : 's'}` : 'at a pace that fits it';
  // The tool is named: asked only to "set a timer", the model did one round and stopped.
  const wait = count ? `minutes: ${Math.max(1, Math.round(Number(count) * minutes))}` : 'the minutes you choose';
  return `${job.trim()}\n\n(Do this again ${every} until I stop you or there is nothing left to do: say briefly what you found, then end every round, this one too, by calling wait_for with ${wait} and this request as the reason. Without that call it does not repeat.)`;
}
