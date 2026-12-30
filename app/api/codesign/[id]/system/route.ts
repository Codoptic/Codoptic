import { z } from 'zod';
import { notFound } from '@/lib/codesign/api';
import { tokensFromCss, tokensFromDesignMd, tokensFromTailwind } from '@/lib/codesign/agent/designSystem';
import { applyChange, readDesign } from '@/lib/codesign/store';
import type { DesignOp } from '@/lib/codesign/types';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ImportBody = z.object({
  kind: z.enum(['css', 'tailwind', 'design-md']),
  /** The file's text: a CSS file with variables, a Tailwind config, or a DESIGN.md. */
  text: z.string().min(1).max(BODY_LIMITS.content),
  /** The revision the person last saw, so an import never lands on a design changed underneath it. */
  base: z.number().int().min(0),
}).strict();

type Params = { params: Promise<{ id: string }> };

/**
 * Reads a project's colours, type and spacing into the design's tokens, as one change in History. Declarations that cannot
 * be taken (a name the design cannot store, a value that is not a plain colour, length or font) are returned, not dropped.
 */
export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  const design = await readDesign(id);
  if (!design) return notFound();
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const parsed = ImportBody.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'Choose a CSS, Tailwind or DESIGN.md file, and send its text.' }, { status: 400 });

  const { kind, text, base } = parsed.data;
  const imported = kind === 'css' ? tokensFromCss(text) : kind === 'tailwind' ? tokensFromTailwind(text) : tokensFromDesignMd(text);
  if (imported.tokens.length === 0) {
    return Response.json({ error: 'No colours, type or spacing were found in that file.', refused: imported.refused }, { status: 422 });
  }
  const ops: DesignOp[] = imported.tokens.map((token) => ({ op: 'token.put', token }));
  const saved = await applyChange(id, { base, by: 'person', ops, label: `Import a design system from ${kind === 'design-md' ? 'DESIGN.md' : kind === 'css' ? 'CSS' : 'Tailwind'}`, requestId: crypto.randomUUID() });
  if (!saved.ok) {
    if (saved.why === 'stale') return Response.json({ error: 'The design changed while you chose the file. Import again.', design: saved.design, revision: saved.revision }, { status: 409 });
    return Response.json({ error: saved.detail ?? 'The import was not saved.' }, { status: 422 });
  }
  return Response.json({ revision: saved.revision, imported: imported.tokens.length, refused: imported.refused });
}
