import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { inTurn, ticFolder } from './store';
import { DEFAULT_SETTINGS, type TicSettings } from './types';
import { mkdir } from 'node:fs/promises';

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Give the time as HH:MM.');

export const TicSettingsSchema = z.object({
  briefAt: clock.nullable(),
  checkin: z.object({ everyMinutes: z.number().int().min(15).max(24 * 60), from: clock, to: clock }).strict().nullable(),
  quiet: z.object({ from: clock, to: clock }).strict().nullable(),
  watches: z.array(z.string().trim().min(1).max(300)).max(20),
  localEndpoint: z.string().max(200).optional(),
  localModel: z.string().max(200).optional(),
  telegram: z.object({ on: z.boolean(), chatId: z.number().int().optional() }).strict().optional(),
  whatsapp: z.object({ on: z.boolean(), jid: z.string().max(80).optional() }).strict().optional(),
  slack: z.object({ on: z.boolean(), userId: z.string().max(40).optional(), teamId: z.string().max(40).optional(), dmChannel: z.string().max(40).optional(), botUserId: z.string().max(40).optional() }).strict().optional(),
  email: z.object({ on: z.boolean(), address: z.string().max(200).optional() }).strict().optional(),
  meetingPrep: z.object({ on: z.boolean(), minutesBefore: z.number().int().min(5).max(120) }).strict().optional(),
  apple: z.object({ on: z.boolean() }).strict().optional(),
  google: z.object({ on: z.boolean(), code: z.boolean().optional(), apps: z.object({ gmail: z.boolean().optional(), calendar: z.boolean().optional(), drive: z.boolean().optional(), docs: z.boolean().optional(), sheets: z.boolean().optional(), slides: z.boolean().optional(), files: z.boolean().optional() }).strict().optional() }).strict().optional(),
  microsoft: z.object({ on: z.boolean(), code: z.boolean().optional(), apps: z.object({ mail: z.boolean().optional(), calendar: z.boolean().optional(), teams: z.boolean().optional(), channels: z.boolean().optional(), files: z.boolean().optional() }).strict().optional() }).strict().optional(),
  mac: z.object({ on: z.boolean() }).strict().optional(),
  research: z.object({ topics: z.array(z.string().trim().min(1).max(200)).min(1).max(8), at: clock }).strict().nullable().optional(),
  learn: z.boolean().optional(),
  look: z.enum(['tick', 'orbit', 'pip']).optional(),
  paused: z.boolean().optional(),
  notify: z.object({ briefs: z.boolean(), checkins: z.boolean(), reminders: z.boolean(), approvals: z.boolean() }).strict().optional(),
  dailyTokens: z.number().int().min(1_000).max(1_000_000_000).optional(),
}).strict();

const file = (ticId: string) => path.join(ticFolder(ticId), 'settings.json');

export async function readSettings(ticId: string): Promise<TicSettings> {
  try {
    return TicSettingsSchema.parse({ ...DEFAULT_SETTINGS, ...JSON.parse(await readFile(file(ticId), 'utf8')) });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return structuredClone(DEFAULT_SETTINGS);
    throw error;
  }
}

/** A change to some settings; a null daily limit takes the limit off. */
export type TicSettingsChange = Partial<Omit<TicSettings, 'dailyTokens'>> & { dailyTokens?: number | null };

export function saveSettings(ticId: string, change: TicSettingsChange): Promise<TicSettings> {
  return inTurn(file(ticId), async () => {
    const merged: Record<string, unknown> = { ...(await readSettings(ticId)), ...change };
    if (merged.dailyTokens === null) delete merged.dailyTokens;
    const next = TicSettingsSchema.parse(merged);
    await mkdir(path.dirname(file(ticId)), { recursive: true, mode: 0o700 });
    await writeFileAtomic(file(ticId), `${JSON.stringify(next, null, 2)}\n`, 0o600);
    return next;
  });
}
