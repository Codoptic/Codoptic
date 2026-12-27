import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import type { ToolCall } from '@/lib/agent/providers';
import { attachedFile } from '@/lib/remote/attachments';
import { reverseDir } from '@/lib/reverse/limits';
import { formatAutonomyBlockedToolMessage } from '../autonomyPolicy';
import { isDeniedWritePath, isProtectedWritePath } from '../protectedPaths';
import { isSecretFilePath, normalizeContextPath } from '../repoMap';
import { beginWrite } from '../toolDeadline';
import type { CodeAgentContext, ToolExecutionResult } from './context';
import type { ToolHost } from './host';

/**
 * Puts a picture, font or other file that is not text into the project, byte for byte. A writer helper's shell cannot write
 * to the project, and text is all the write tools knew: asked to use an attached photo, the writers sent "a JPEG" as words
 * three times and left a 680-byte text file named wallpaper-2.jpg.
 */

const NOT_TEXT = /\.(png|jpe?g|gif|webp|avif|heic|bmp|ico|icns|tiff?|pdf|woff2?|ttf|otf|eot|mp[34]|m4a|wav|ogg|flac|mov|webm|zip|gz|tgz|7z|tar|wasm|sqlite3?|xlsx|docx|pptx)$/i;

export const isNotText = (filePath: string): boolean => NOT_TEXT.test(filePath);

const refuse = (content: string): ToolExecutionResult => ({ content, isError: true, recoverable: true });

export const notTextRefusal = (filePath: string): ToolExecutionResult =>
  refuse(`${filePath} is not a text file, so nothing was written: its content cannot be sent as words. To use a file that exists, such as a picture the person attached, name it: {"path": "${filePath}", "copyFrom": "<its path>", "reason": "…"}. To make a new one, run a command that produces it.`);

/** The real path of a spec or diagram the reverse tools wrote, or null for anything else. */
async function writtenSpec(from: string): Promise<string | null> {
  if (!/\.(md|dsl)$/.test(from)) return null;
  const [specs, file] = await Promise.all([fs.realpath(path.join(reverseDir(), 'specs')), fs.realpath(from)]).catch(() => [null, null]);
  return specs && file?.startsWith(`${specs}${path.sep}`) ? file : null;
}

/** The real path of a file to copy: one the person attached, a written spec, or one in the project that is not a secret. */
async function sourceOf(root: string, from: string): Promise<string | null> {
  const attached = await attachedFile(from);
  if (attached) return attached;
  const spec = await writtenSpec(from);
  if (spec) return spec;
  const [base, file] = await Promise.all([fs.realpath(root), fs.realpath(path.resolve(root, from))]).catch(() => [null, null]);
  if (!base || !file?.startsWith(`${base}${path.sep}`)) return null;
  return isSecretFilePath(path.relative(base, file)) ? null : file;
}

/** Whether the folder the file goes into is really inside the project, links followed. */
async function staysInside(root: string, target: string): Promise<boolean> {
  const base = await fs.realpath(root);
  let folder = path.dirname(target);
  for (;;) {
    const real = await fs.realpath(folder).catch(() => null);
    if (real) return real === base || real.startsWith(`${base}${path.sep}`);
    const up = path.dirname(folder);
    if (up === folder) return false;
    folder = up;
  }
}

/** Copies each file; stops at the first it may not write. A file that was there before this run is never replaced. */
export async function copyFiles(host: ToolHost, call: ToolCall, ctx: CodeAgentContext, files: ReadonlyArray<{ path: string; from: string }>): Promise<ToolExecutionResult> {
  const plan: Array<{ path: string; target: string; source: string }> = [];
  for (const file of files) {
    const target = path.resolve(ctx.root, file.path);
    if (!target.startsWith(`${path.resolve(ctx.root)}${path.sep}`) || !(await staysInside(ctx.root, target))) return refuse(`${file.path} is outside the project, so nothing was copied.`);
    if (isDeniedWritePath(file.path) || isProtectedWritePath(file.path) || isSecretFilePath(file.path)) return refuse(`${file.path} is protected, so nothing was copied there.`);
    const source = await sourceOf(ctx.root, file.from);
    if (!source || !(await fs.stat(source)).isFile()) return refuse(`Nothing was copied: ${file.from} is not a file the person attached or a readable file in this project.`);
    plan.push({ path: file.path, target, source });
  }
  const decision = host.decide('create_files', ctx.autonomy);
  if (decision.permission === 'blocked' || ctx.autonomy === 'suggest_only') {
    return { ...refuse(formatAutonomyBlockedToolMessage('create_files', ctx.autonomy, decision.reason)), refused: ctx.autonomy === 'suggest_only' ? 'mode' : 'needs_approval' };
  }
  if (decision.permission === 'approval_required') {
    const parked = await host.parkApproval(call, ctx, 'create_files', decision.reason);
    if (parked) return parked;
  }
  const lines: string[] = [];
  const mine = (ctx.copiedFiles ??= new Set<string>());
  for (const file of plan) {
    beginWrite();
    const there = await fs.lstat(file.target).catch(() => null);
    if (there && !mine.has(file.path)) {
      const same = there.isFile() && (await fs.readFile(file.target)).equals(await fs.readFile(file.source));
      if (!same) return refuse([...lines, `${file.path} exists already, so it was not replaced. Choose another name, or remove it first if this run made it.`].join('\n'));
    } else {
      await fs.mkdir(path.dirname(file.target), { recursive: true });
      if (there) await fs.rm(file.target);
      await fs.copyFile(file.source, file.target, constants.COPYFILE_EXCL);
      await fs.chmod(file.target, 0o644);
      mine.add(file.path);
    }
    lines.push(`Copied ${path.basename(file.source)} to ${file.path} (${(await fs.stat(file.target)).size.toLocaleString('en-AU')} bytes, unchanged).`);
  }
  return { content: lines.join('\n') };
}

/** The entries of a create_files call that name a file to copy. */
export function copiesIn(files: readonly unknown[]): Array<{ path: string; from: string }> {
  return files.flatMap((file) => {
    const entry = file as { path?: unknown; copyFrom?: unknown } | null;
    return typeof entry?.path === 'string' && typeof entry.copyFrom === 'string' && entry.copyFrom.trim() ? [{ path: normalizeContextPath(entry.path), from: entry.copyFrom.trim() }] : [];
  });
}
