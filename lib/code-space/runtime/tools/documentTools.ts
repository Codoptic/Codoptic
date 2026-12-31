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
import { chatTurnWithToolsStream, type ProviderSession, type ToolCall } from '@/lib/agent/providers';
import type { TurnStream } from '@/lib/codesign/agent/loop';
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

/** The run's own model for the claim check: the session the run talks with, on the run's stop signal. None when the run has no session. */
export function runsOwnModel(session: ProviderSession | undefined): TurnStream | undefined {
  if (!session) return undefined;
  return (messages, tools, signal) => chatTurnWithToolsStream(session, messages, tools, { signal, usage: { kind: 'check', agent: 'codoptic' } });
}

export async function runMakeDocumentCode(call: ToolCall, ctx: CodeAgentContext, ask: TurnStream | undefined = runsOwnModel(ctx.modelSession)): Promise<ToolExecutionResult> {
  if (call.input.action === 'read') return { content: 'Use read_document to read a file.', isError: true, recoverable: true };
  const options = { ...(ctx.given ? { given: ctx.given } : {}), ...(ask ? { ask } : {}), signal: ctx.signal };
  const made = call.input.action === 'edit' ? undefined : await runMakeDocument(call.input, ctx.root, drawAllPages, draftsOf(ctx), options);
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
