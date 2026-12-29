import { promises as fs, readFileSync } from 'node:fs';
import { EFFORT_LEVELS, effortFromSavedThinking, type EffortLevel } from '@/lib/agent/providers/effort';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { providerKeyState } from '@/lib/agent/providers/savedKeys';
import { REMOTE_PROVIDER_IDS } from '@/lib/agent/providers/schema';
import { PHONE_MODELS, type PhoneModel } from './options';

/**
 * The model and thinking a phone's new sessions start with, kept on this Mac. A blank model means the Mac's own default.
 * The page's other choices live in the browser on the Mac and cannot be read from the phone, so only these are kept here.
 */
export interface PhoneDefaults { model: PhoneModel | ''; effort: EffortLevel }

/** A saved default from before levels existed has only `thinking`: on reads as Medium, off as Off. */
const Stored = z
  .object({ model: z.enum(PHONE_MODELS).or(z.literal('')).default(''), effort: z.enum(EFFORT_LEVELS).optional(), thinking: z.boolean().optional() })
  .transform(({ model, effort, thinking }) => ({ model, effort: effortFromSavedThinking(thinking, effort) ?? 'off' }) as PhoneDefaults);

function defaultsFile(): string {
  return path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'phone', 'defaults.json');
}

/** What a new session from the phone starts with, when its request names no model or thinking. */
export function phoneDefaults(): PhoneDefaults {
  try {
    const parsed = Stored.safeParse(JSON.parse(readFileSync(defaultsFile(), 'utf8')));
    return parsed.success ? parsed.data : { model: '', effort: 'off' };
  } catch {
    return { model: '', effort: 'off' };
  }
}

export async function savePhoneDefaults(next: PhoneDefaults): Promise<void> {
  await fs.mkdir(path.dirname(defaultsFile()), { recursive: true, mode: 0o700 });
  await writeFileAtomic(defaultsFile(), `${JSON.stringify(Stored.parse(next), null, 2)}\n`, 0o600);
}

/** The page's view: which providers can answer now (from their key, never the key itself), the models a phone may use, and the defaults. */
export function modelsView() {
  const providers = REMOTE_PROVIDER_IDS.map((id) => ({ id, ...providerKeyState(id) })).filter((item) => item.state !== 'none');
  return { providers: providers.map(({ id, state }) => ({ id, state })), models: [...PHONE_MODELS], defaults: phoneDefaults() };
}
