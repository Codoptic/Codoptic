import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { withFileLock } from '@/lib/code-space/runtime/fileLock';

/**
 * The phones that may reach this Mac, and what the fixed address needs. Both files are in the user's Codoptic folder, which
 * the agent's shell sandbox cannot write to; secrets.json is a name its file and shell rules already treat as a secret.
 */

const PushSchema = z.object({ endpoint: z.url().max(1_000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) });
/** Which kinds of news a phone is pushed. Missing means on: a phone paired before this existed gets all three. */
export const AlertsSchema = z.object({ needs: z.boolean(), done: z.boolean(), stuck: z.boolean() });
export type PhoneAlerts = z.infer<typeof AlertsSchema>;
export const ALL_ALERTS: PhoneAlerts = { needs: true, done: true, stuck: true };

const PhoneSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** The passkey: its id and public key. The private half never leaves the phone. */
  credentialId: z.string(),
  publicKey: z.string(),
  counter: z.number(),
  transports: z.array(z.string()).optional(),
  createdAt: z.number(),
  lastSeenAt: z.number(),
  push: PushSchema.optional(),
  alerts: AlertsSchema.optional(),
});
const StateSchema = z.object({ version: z.literal(1), enabled: z.boolean(), userId: z.string(), phones: z.array(PhoneSchema) });
const SecretsSchema = z.object({
  url: z.string().optional(),
  port: z.number().optional(),
  tunnelToken: z.string().optional(),
  vapidPublic: z.string().optional(),
  vapidPrivate: z.string().optional(),
}).loose();

export type Phone = z.infer<typeof PhoneSchema>;
export type PushSubscription = z.infer<typeof PushSchema>;
export type RemoteState = z.infer<typeof StateSchema>;
export type RemoteSecrets = z.infer<typeof SecretsSchema>;
export const PushSubscriptionSchema = PushSchema;

export const remoteDir = () => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'remote');
const stateFile = () => path.join(remoteDir(), 'phones.json');
export const diagramsFile = () => path.join(remoteDir(), 'diagrams.json');
export const forgetDiagrams = (): Promise<void> => fs.rm(diagramsFile(), { force: true });
const secretsFile = () => path.join(remoteDir(), 'secrets.json');

async function read<T>(file: string, schema: z.ZodType<T>): Promise<T | null> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  // A damaged list must not read as "no phones": that would let the next pairing replace it without a word.
  return schema.parse(JSON.parse(text));
}

export async function readRemote(): Promise<RemoteState> {
  return (await read(stateFile(), StateSchema)) ?? { version: 1, enabled: false, userId: '', phones: [] };
}

export async function updateRemote<T>(change: (state: RemoteState) => T): Promise<T> {
  await fs.mkdir(remoteDir(), { recursive: true, mode: 0o700 });
  return withFileLock(stateFile(), async () => {
    const state = await readRemote();
    state.userId ||= randomBytes(32).toString('base64url');
    const result = change(state);
    await writeFileAtomic(stateFile(), JSON.stringify(state, null, 1), 0o600);
    return result;
  });
}

export async function readRemoteSecrets(): Promise<RemoteSecrets> {
  return (await read(secretsFile(), SecretsSchema)) ?? {};
}

export async function updateRemoteSecrets(change: (secrets: RemoteSecrets) => void): Promise<RemoteSecrets> {
  await fs.mkdir(remoteDir(), { recursive: true, mode: 0o700 });
  return withFileLock(secretsFile(), async () => {
    const secrets = await readRemoteSecrets();
    change(secrets);
    await writeFileAtomic(secretsFile(), JSON.stringify(secrets, null, 1), 0o600);
    return secrets;
  });
}
