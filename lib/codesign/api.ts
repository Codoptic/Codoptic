/** Request shapes and small helpers for the Codesign routes. Kept forgiving for small models: few fields, short messages. */
import { z } from 'zod';
import { LIMITS } from '@/lib/codesign/ops';
import { VERSION_NAME_MAX } from '@/lib/codesign/types';
import { requestProblem } from '@/lib/security/requestProblem';

export const ChangeBody = z
  .object({
    base: z.number().int().min(0),
    by: z.enum(['person', 'agent']),
    ops: z.array(z.object({ op: z.string() }).passthrough()).max(LIMITS.opsPerChange),
    label: z.string().max(200).optional(),
    merge: z.string().max(100).optional(),
    requestId: z.string().min(1).max(100),
  })
  .strict();

export const CreateBody = z
  .object({
    title: z.string().max(200).optional(),
    kind: z.string().max(20).optional(),
    size: z.object({ label: z.string().max(40), w: z.number().int().min(100).max(4000), h: z.number().int().min(100).max(4000), kind: z.enum(['screen', 'slide', 'document', 'poster', 'social', 'free']).optional() }).strict().optional(),
  })
  .strict();

export const WhoBody = z
  .object({
    who: z.enum(['person', 'agent']),
    requestId: z.string().min(1).max(100).optional(),
  })
  .strict();

export const VersionBody = z.object({ name: z.string().max(VERSION_NAME_MAX).optional() }).strict();

/** Uploads are bytes. The most any one may be is the largest kind allowed (video). */
export const UPLOAD_LIMIT = 50 * 1024 * 1024;

export function badRequest(error: z.ZodError): Response {
  return Response.json({ error: requestProblem(error) }, { status: 400 });
}

export const notFound = (what = 'There is no such design.') => Response.json({ error: what }, { status: 404 });
