import { z } from 'zod';
import { ProviderIdSchema } from '@/lib/agent/providers/schema';
import { checkOutboundModelUrl } from '@/lib/security/outboundUrl';
import { guardPath } from '@/lib/security/pathGuard';

/** Which model a page asks for. The key travels in the request only and is never written to a record. */
export const ModelTargetSchema = z.object({
  providerId: ProviderIdSchema,
  model: z.string().max(300).default(''),
  apiKey: z.string().max(4_000).optional(),
  endpoint: z.string().max(2_000).optional(),
});
export type ModelTarget = z.infer<typeof ModelTargetSchema>;

/** The project folder to work in, or why this request is refused: a folder off limits, or a model address that is not one. */
export function checkTargets(projectRoot: string, targets: ModelTarget[]): { ok: true; root: string } | { ok: false; error: string } {
  const guarded = guardPath(projectRoot);
  if (!guarded.ok) return { ok: false, error: guarded.reason ?? 'Invalid project path' };
  for (const target of targets) {
    if (!target.endpoint) continue;
    const endpoint = checkOutboundModelUrl(target.endpoint);
    if (!endpoint.ok) return { ok: false, error: `Model endpoint refused: ${endpoint.error}` };
  }
  return { ok: true, root: guarded.resolved };
}

/** Errors these features raise are written for the person; only the first line, so no stack or command output goes out. */
export const saidPlainly = (error: unknown, fallback: string): string => (error instanceof Error && error.message ? error.message.split('\n')[0]!.slice(0, 600) : fallback);
