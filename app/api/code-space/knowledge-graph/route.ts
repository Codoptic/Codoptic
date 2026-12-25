import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { toPublicError } from '@/lib/code-space/runtime/publicErrors';
import { NextRequest } from 'next/server';
import { promises as fs } from 'node:fs';
import { z } from 'zod';
import { guardPath } from '@/lib/security/pathGuard';
import {
  buildKnowledgeGraph,
  knowledgeGraphMetadata,
  knowledgeGraphPaths,
} from '@/lib/code-space/runtime/knowledgeGraph';
import { requestProblem } from '@/lib/security/requestProblem';

export const runtime = 'nodejs';

const BuildSchema = z.object({
  projectRoot: z.string(),
  semantic: z.boolean().optional().default(false),
  maxFiles: z.number().optional(),
  foundry: z
    .object({ apiKey: z.string().optional(), endpoint: z.string().optional(), model: z.string().optional() })
    .optional(),
});

/** GET /api/code-space/knowledge-graph?root=<abs> — cached graph metadata ({ exists: false } when none is built: not an error). */
export async function GET(req: NextRequest) {
  const root = req.nextUrl.searchParams.get('root') ?? '';
  const guarded = guardPath(root);
  if (!guarded.ok) return Response.json({ error: guarded.reason ?? 'Invalid project path' }, { status: 400 });
  const metadata = await knowledgeGraphMetadata(guarded.resolved);
  if (!metadata) return Response.json({ exists: false });
  return Response.json({ exists: true, metadata });
}

/** POST /api/code-space/knowledge-graph — (re)build the knowledge graph for a project. */
export async function POST(req: NextRequest) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = BuildSchema.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: requestProblem(parsed.error) }, { status: 400 });
  const guarded = guardPath(parsed.data.projectRoot);
  if (!guarded.ok) return Response.json({ error: guarded.reason ?? 'Invalid project path' }, { status: 400 });

  try {
    const metadata = await buildKnowledgeGraph(guarded.resolved, {
      semantic: parsed.data.semantic,
      maxFiles: parsed.data.maxFiles,
      foundry: parsed.data.foundry,
      signal: req.signal,
    });
    const { htmlPath } = knowledgeGraphPaths(guarded.resolved);
    await fs.access(htmlPath);
    return Response.json({ ok: true, metadata });
  } catch (error) {
    return Response.json({ ok: false, error: toPublicError(error, 'The knowledge graph could not be built.').message }, { status: 500 });
  }
}
