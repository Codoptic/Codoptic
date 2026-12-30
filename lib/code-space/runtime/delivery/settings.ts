import { promises as fs } from 'node:fs';
import { z } from 'zod';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { writeFileAtomic } from '../atomicWrite';
import { withFileLock } from '../fileLock';

/**
 * Per-project delivery settings: "Start work from issues" and what happens after. Off by default. One file in the project's
 * state folder, so the repository never holds it and a person's choice survives a restart.
 */
export const DEFAULT_LABEL = 'codoptic';

export const DeliverySettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    /** The issue label that starts a run. Only a label added by someone who can write to the repository counts. */
    label: z
      .string()
      .trim()
      .min(1)
      .max(50)
      .regex(/^[^\u0000-\u001f,]+$/, 'A label name cannot hold commas or control characters.')
      .default(DEFAULT_LABEL),
    /** 'wait': the person says yes before the pull request opens (the default). 'draft': it opens as a draft by itself. */
    openAs: z.enum(['wait', 'draft']).default('wait'),
    /** After a Codoptic pull request merges, watch the checks and deployments on main for a while. */
    watchMain: z.boolean().default(true),
    /** Off by default. On a public repository, pictures of screens are pushed and shown only when this is on. */
    showScreenshotsOnPublic: z.boolean().default(false),
  })
  .strict();
export type DeliverySettings = z.infer<typeof DeliverySettingsSchema>;

/** A project's settings as stored: the project root is kept so a loop can find every project with delivery turned on. */
export const DeliveryFileSchema = z.object({ version: z.literal(1), projectRoot: z.string().min(1), projectName: z.string().default(''), settings: DeliverySettingsSchema });
export type DeliveryFile = z.infer<typeof DeliveryFileSchema>;

export const deliverySettingsFile = (projectRoot: string): string => projectStatePath(projectRoot, 'delivery.json');

export function defaultDeliveryFile(projectRoot: string, projectName: string): DeliveryFile {
  return { version: 1, projectRoot, projectName, settings: DeliverySettingsSchema.parse({}) };
}

export async function readDeliveryFile(projectRoot: string): Promise<DeliveryFile | null> {
  try {
    const parsed = DeliveryFileSchema.safeParse(JSON.parse(await fs.readFile(deliverySettingsFile(projectRoot), 'utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Saves a change to the settings. Only the fields sent change; the rest keep their value. */
export async function patchDeliverySettings(projectRoot: string, projectName: string, patch: unknown): Promise<{ ok: true; file: DeliveryFile } | { ok: false; error: string }> {
  const partial = z.object({ enabled: z.boolean(), label: z.string(), openAs: z.enum(['wait', 'draft']), watchMain: z.boolean(), showScreenshotsOnPublic: z.boolean() }).partial().strict().safeParse(patch);
  if (!partial.success) return { ok: false, error: 'Only enabled, label, openAs, watchMain and showScreenshotsOnPublic can be changed.' };
  const file = deliverySettingsFile(projectRoot);
  return withFileLock(file, async () => {
    const current = (await readDeliveryFile(projectRoot)) ?? defaultDeliveryFile(projectRoot, projectName);
    const merged = DeliverySettingsSchema.safeParse({ ...current.settings, ...partial.data });
    if (!merged.success) return { ok: false as const, error: merged.error.issues[0]?.message ?? 'The settings are not valid.' };
    const next: DeliveryFile = { ...current, projectName: projectName || current.projectName, settings: merged.data };
    await fs.mkdir(projectStatePath(projectRoot), { recursive: true, mode: 0o700 });
    await writeFileAtomic(file, JSON.stringify(next, null, 2), 0o600);
    return { ok: true as const, file: next };
  });
}
