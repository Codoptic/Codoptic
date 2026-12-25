import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isCodeSpaceHiddenPath } from '@/lib/code-space/core';
import { realPathWithin, resolveCodeSpaceChild } from '@/lib/code-space/runtime/filePaths';
import { isProtectedWriteTarget } from '@/lib/security/pathGuard';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { processShared } from '@/lib/processShared';
import { publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';

export const runtime = 'nodejs';

/** Largest file the editor opens or saves. */
const MAX_EDITOR_FILE_BYTES = 8 * 1024 * 1024;

const Query = z.object({
  rootPath: z.string().optional(),
  path: z.string().optional(),
  revealHidden: z.enum(['true', 'false']).optional(),
});

const Body = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('read'),
    rootPath: z.string().min(1),
    path: z.string().min(1),
  }),
  z.object({
    action: z.literal('write'),
    rootPath: z.string().min(1),
    path: z.string().min(1),
    content: z.string(),
    expectedHash: z.string().optional(),
  }),
  z.object({
    action: z.literal('mkdir'),
    rootPath: z.string().min(1),
    path: z.string().min(1),
  }),
  z.object({
    action: z.literal('delete'),
    rootPath: z.string().min(1),
    path: z.string().min(1),
  }),
  z.object({
    action: z.literal('rename'),
    rootPath: z.string().min(1),
    path: z.string().min(1),
    nextPath: z.string().min(1),
  }),
  z.object({
    action: z.literal('duplicate'),
    rootPath: z.string().min(1),
    path: z.string().min(1),
    nextPath: z.string().min(1),
  }),
]);

function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const parsed = Query.safeParse({
    rootPath: url.searchParams.get('rootPath') ?? undefined,
    path: url.searchParams.get('path') ?? undefined,
    revealHidden: url.searchParams.get('revealHidden') ?? undefined,
  });
  if (!parsed.success) return NextResponse.json({ error: 'Invalid query' }, { status: 400 });

  const resolved = resolveCodeSpaceChild(parsed.data.rootPath ?? '', parsed.data.path ?? '');
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: 400 });

  try {
    const dirents = await fs.readdir(resolved.child, { withFileTypes: true });
    const revealHidden = parsed.data.revealHidden === 'true';
    const entries = await Promise.all(
      dirents
        .filter((dirent) => {
          if (!dirent.isDirectory() && !dirent.isFile()) return false;
          return revealHidden || !isCodeSpaceHiddenPath(dirent.name, dirent.isDirectory());
        })
        .map(async (dirent) => {
          const absolute = path.join(resolved.child, dirent.name);
          const stat = await fs.stat(absolute);
          const rel = path.relative(resolved.root, absolute).replace(/\\/g, '/');
          return {
            name: dirent.name,
            path: rel,
            type: dirent.isDirectory() ? 'dir' : 'file',
            size: stat.size,
            modifiedAt: stat.mtimeMs,
            hidden: isCodeSpaceHiddenPath(dirent.name, dirent.isDirectory()),
          };
        }),
    );

    entries.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return NextResponse.json({ rootPath: resolved.root, path: resolved.rel, entries });
  } catch (err) {
    return publicErrorResponse(err);
  }
}

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const json = read.value ?? {};
  const parsed = Body.safeParse(json);
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body', details: parsed.error.issues }, { status: 400 });

  const mutating = parsed.data.action !== 'read';
  const resolved = resolveCodeSpaceChild(parsed.data.rootPath, parsed.data.path, { allowRoot: !mutating });
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: 400 });
  const realRel = await realPathWithin(resolved.root, resolved.child);
  if (realRel === null) {
    return NextResponse.json({ error: 'File path resolves outside the project root (symlink).' }, { status: 400 });
  }
  if (mutating && (isProtectedWriteTarget(resolved.rel) || isProtectedWriteTarget(realRel))) {
    return NextResponse.json({ error: `Writes to ${resolved.rel} are refused: it is version-control or credential storage.` }, { status: 403 });
  }

  if (parsed.data.action === 'read') {
    try {
      const info = await fs.stat(resolved.child);
      if (info.size > MAX_EDITOR_FILE_BYTES) {
        return NextResponse.json({ error: `File is too large to open (${Math.round(info.size / 1024 / 1024)} MiB; limit ${MAX_EDITOR_FILE_BYTES / 1024 / 1024} MiB).` }, { status: 413 });
      }
      const buffer = await fs.readFile(resolved.child);
      if (buffer.includes(0)) return NextResponse.json({ error: 'Binary files cannot be opened in Code Space yet.' }, { status: 415 });
      const content = buffer.toString('utf8');
      return NextResponse.json({
        path: resolved.rel,
        content,
        hash: sha256(content),
        modifiedAt: (await fs.stat(resolved.child)).mtimeMs,
      });
    } catch (err) {
      return publicErrorResponse(err);
    }
  }

  if (parsed.data.action === 'mkdir') {
    try {
      await fs.mkdir(resolved.child, { recursive: true });
      return NextResponse.json({ path: resolved.rel, createdAt: Date.now() });
    } catch (err) {
      return publicErrorResponse(err);
    }
  }

  if (parsed.data.action === 'delete') {
    try {
      await fs.rm(resolved.child, { recursive: true, force: false });
      return NextResponse.json({ path: resolved.rel, deletedAt: Date.now() });
    } catch (err) {
      return publicErrorResponse(err);
    }
  }

  if (parsed.data.action === 'rename' || parsed.data.action === 'duplicate') {
    const target = resolveCodeSpaceChild(parsed.data.rootPath, parsed.data.nextPath, { allowRoot: false });
    if (!target.ok) return NextResponse.json({ error: target.error }, { status: 400 });
    const realTarget = await realPathWithin(target.root, target.child);
    if (realTarget === null) {
      return NextResponse.json({ error: 'Target path resolves outside the project root (symlink).' }, { status: 400 });
    }
    if (isProtectedWriteTarget(target.rel) || isProtectedWriteTarget(realTarget)) {
      return NextResponse.json({ error: `Writes to ${target.rel} are refused: it is version-control or credential storage.` }, { status: 403 });
    }
    try {
      await fs.mkdir(path.dirname(target.child), { recursive: true });
      if (parsed.data.action === 'rename') {
        // fs.rename silently replaces an existing target; refuse instead of destroying a file.
        if (await fs.lstat(target.child).then(() => true, () => false)) {
          return NextResponse.json({ error: `${target.rel} already exists.`, code: 'EXISTS' }, { status: 409 });
        }
        await fs.rename(resolved.child, target.child);
        return NextResponse.json({ path: resolved.rel, nextPath: target.rel, renamedAt: Date.now() });
      }
      await fs.cp(resolved.child, target.child, { recursive: true, errorOnExist: true });
      return NextResponse.json({ path: resolved.rel, nextPath: target.rel, duplicatedAt: Date.now() });
    } catch (err) {
      return publicErrorResponse(err);
    }
  }

  return oneSaveAtATime(resolved.child, () => save(resolved, parsed.data as WriteBody));
}

type WriteBody = Extract<z.infer<typeof Body>, { action: 'write' }>;

/** Saves to one file wait for each other, so the second of two sent together sees the first and is told of the conflict. */
const saving = processShared('fileSaves', () => new Map<string, Promise<unknown>>());
async function oneSaveAtATime<T>(file: string, work: () => Promise<T>): Promise<T> {
  const mine = (saving.get(file) ?? Promise.resolve()).then(work, work);
  saving.set(file, mine);
  try {
    return await mine;
  } finally {
    if (saving.get(file) === mine) saving.delete(file);
  }
}

async function save(resolved: { child: string; rel: string }, input: WriteBody): Promise<NextResponse> {
  try {
    let currentHash: string | null = null;
    try {
      currentHash = sha256(await fs.readFile(resolved.child, 'utf8'));
    } catch {
      currentHash = null;
    }
    if (Buffer.byteLength(input.content) > MAX_EDITOR_FILE_BYTES) {
      return NextResponse.json({ error: 'Content is too large to save from the editor.' }, { status: 413 });
    }
    // M12: overwriting an existing file needs the hash the editor loaded, so a save can never
    // silently discard changes the agent or another tab made in the meantime.
    if (currentHash && !input.expectedHash) {
      return NextResponse.json(
        { error: 'This file already exists. Reload it before saving so changes made elsewhere are not lost.', code: 'CONFLICT', currentHash },
        { status: 409 },
      );
    }
    if (input.expectedHash && currentHash && input.expectedHash !== currentHash) {
      return NextResponse.json(
        {
          error: 'File changed externally. Review the latest content before overwriting.',
          code: 'CONFLICT',
          currentHash,
        },
        { status: 409 },
      );
    }
    await fs.mkdir(path.dirname(resolved.child), { recursive: true });
    const temp = `${resolved.child}.codoptic-${process.pid}-${Date.now()}.tmp`;
    try {
      await fs.writeFile(temp, input.content, 'utf8');
      await fs.rename(temp, resolved.child);
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => undefined);
      throw error;
    }
    return NextResponse.json({ path: resolved.rel, hash: sha256(input.content), savedAt: Date.now() });
  } catch (err) {
    return publicErrorResponse(err);
  }
}
