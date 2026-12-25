import { clientMessage } from '@/lib/code-space/runtime/publicErrors';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { z } from 'zod';
import { RemoteProviderIdSchema } from '@/lib/agent/providers/schema';
import { runPipeline } from '@/lib/agent/planning/pipeline';
import { runDiagramAgent } from '@/lib/agent/diagram/diagramAgent';
import path from 'node:path';
import { makeSseStream } from '@/lib/util/stream';
import { methodNotAllowedResponse } from '@/lib/util/http';
import { defaultRepoPath } from '@/lib/security/pathGuard';
import { resolveProviderApiKey, providerKeyHint, resolveProviderEndpoint } from '@/lib/agent/providers';
import { RepoSourceError, resolveRepoSource, type ResolvedRepoSource } from '@/lib/agent/repo/repoSource';
import { optionalUrl } from '@/lib/agent/planning/requestValidation';
import { requestProblem } from '@/lib/security/requestProblem';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.object({
  provider: RemoteProviderIdSchema,
  model: z.string(),
  apiKey: z.string().optional(),
  endpoint: z.string().optional(),
  rootPath: z.string().optional(),
  allowSensitive: z.boolean().optional(),
  kind: z.enum(['architecture', 'sequence', 'class', 'data-flow', 'deployment']).default('architecture'),
  focus: z.string().default(''),
  topK: z.number().int().min(5).max(120).optional(),
  ignoredFolders: z.array(z.string()).max(100).optional(),
  quickMode: z.boolean().optional().default(false),
  maxMode: z.boolean().optional().default(false),
  instructionMode: z.boolean().optional().default(false),
  source: z
    .object({
      sourceType: z.enum(['local', 'github']).optional(),
      repoPath: z.string().optional(),
      repoUrl: optionalUrl,
      authMode: z.enum(['none', 'pat']).optional(),
      pat: z.string().optional(),
    })
    .partial()
    .optional(),
});

const analyzeMethodNotAllowed = () =>
  methodNotAllowedResponse(
    'POST with repo info, provider creds, and analysis settings is required to run the pipeline.',
    ['POST'],
  );

// Motivation vs Logic: this makes the agent analyzer explain its POST-only contract instead of showing the default 404.
export function GET() {
  return analyzeMethodNotAllowed();
}

export function HEAD() {
  return analyzeMethodNotAllowed();
}

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const json = read.value ?? {};
  const parsed = Body.safeParse(json);
  if (!parsed.success) {
    return new Response(JSON.stringify({ error: requestProblem(parsed.error) }), { status: 400 });
  }

  const cfg = parsed.data;
  const apiKey = resolveProviderApiKey(cfg.provider, cfg.apiKey);
  if (!apiKey) {
    return new Response(
      JSON.stringify({
        error: `No API key found for ${cfg.provider}. Set ${providerKeyHint(cfg.provider)} in .env.local or enter a key in the UI.`,
      }),
      { status: 400 },
    );
  }

  let repoSource: ResolvedRepoSource;
  try {
    repoSource = await resolveRepoSource({
      path: cfg.rootPath ?? defaultRepoPath(),
      allowSensitive: cfg.allowSensitive,
      source: cfg.source
        ? {
            sourceType: cfg.source.sourceType,
            repoPath: cfg.source.repoPath,
            repoUrl: cfg.source.repoUrl,
            authMode: cfg.source.authMode,
            pat: cfg.source.pat,
          }
        : undefined,
    });
  } catch (err) {
    if (err instanceof RepoSourceError && err.code === 'PAT_REQUIRED') {
      return new Response(JSON.stringify({ error: err.message, code: err.code }), { status: 401 });
    }
    return new Response(JSON.stringify({ error: clientMessage(err) }), { status: 400 });
  }
  const endpointCheck = resolveProviderEndpoint(cfg.provider, cfg.endpoint, cfg.apiKey);
  if (!endpointCheck.ok) {
    return new Response(JSON.stringify({ error: endpointCheck.error }), { status: 400 });
  }
  const endpoint = endpointCheck.endpoint;

  const { stream, send, close } = makeSseStream();
  const ac = new AbortController();
  req.signal.addEventListener('abort', () => ac.abort());

  const session = { id: cfg.provider, model: cfg.model, apiKey, endpoint };
  // The agent explores the code with the Code Space tools and checks its own diagram. Quick mode keeps the one-pass pipeline for speed,
  // and Document Mode keeps it for the guide it writes alongside the diagram.
  const useAgent = !cfg.quickMode && !cfg.instructionMode;
  const run = useAgent
    ? (send({ type: 'stage', stage: 'validate', status: 'done', message: 'Credentials ready' }),
      runDiagramAgent(
        {
          root: repoSource.rootPath,
          projectName: path.basename(repoSource.rootPath),
          session,
          kind: cfg.kind,
          focus: cfg.focus,
          deadlineMs: cfg.maxMode ? 20 * 60_000 : 10 * 60_000,
          signal: ac.signal,
        },
        send,
      ))
    : runPipeline(
    {
      repoSource,
      session,
      kind: cfg.kind,
      focus: cfg.focus,
      topK: cfg.topK,
      ignoredFolders: cfg.ignoredFolders,
      quickMode: cfg.quickMode,
      maxMode: cfg.maxMode,
      instructionMode: cfg.instructionMode,
      signal: ac.signal,
    },
    send,
  );
  run
    .catch((err) => {
      send({ type: 'error', stage: 'pipeline', message: clientMessage(err) });
      send({ type: 'done' });
    })
    .finally(() => close());

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
