/**
 * Code Space's two document tools, the same as Tic's make_document read and edit actions, split in two so the
 * permissions are right: `read_document` only reads, so it runs in Ask and Plan mode too; `make_document` writes, so
 * the registry asks for approval before it runs. Every file it makes is recorded in the change ledger as a new file,
 * so undo removes it. The original is never changed.
 */
import { noteOpenFigures } from '@/lib/documents/figureGate';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ToolCall } from '@/lib/agent/providers';
import { readAction, editAction } from '@/lib/documents/fileActions';
import { drawAllPages, runMakeDocument, type Drafts } from '@/lib/documents/tool';
import type { CodeAgentContext, ToolExecutionResult } from './context';

const WRITTEN = new Set(['.docx', '.pptx', '.xlsx', '.pdf']);

/** The files each run has made, so a document sent again takes the place of its draft. Kept only as long as the run is. */
const DRAFTS = new WeakMap<CodeAgentContext, Drafts>();
function draftsOf(ctx: CodeAgentContext): Drafts {
  const kept = DRAFTS.get(ctx) ?? new Map();
  DRAFTS.set(ctx, kept);
  return kept;
}

export async function runReadDocument(call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const out = await readAction(call.input, ctx.root);
  return { content: out.text, isError: out.failed === true, recoverable: true };
}

export async function runMakeDocumentCode(call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  if (call.input.action === 'read') return { content: 'Use read_document to read a file.', isError: true, recoverable: true };
  const made = call.input.action === 'edit' ? undefined : await runMakeDocument(call.input, ctx.root, drawAllPages, draftsOf(ctx), ctx.given ? { given: ctx.given } : {});
  const out = made ?? (await editAction(call.input, ctx.root));
  if (out.failed) return { content: out.text, isError: true, recoverable: true };
  if (made?.unsourced) noteOpenFigures((ctx.unsourced ??= new Map()), made.unsourced);
  for (const file of out.files ?? []) {
    if (!WRITTEN.has(path.extname(file.path).toLowerCase())) continue;
    const rel = path.relative(ctx.root, file.path).split(path.sep).join('/');
    if (!rel || rel.startsWith('..')) continue;
    // A binary file has no text to keep: the record holds its hash, so undo removes it only while it is unchanged.
    const sha256 = createHash('sha256').update(await readFile(file.path)).digest('hex');
    ctx.ledger.set(rel, { beforeContent: '', afterContent: '', deleted: false, existedBefore: false, sha256 });
    await ctx.emitRuntime('file.created', { path: rel });
  }
  return { content: out.text };
}
