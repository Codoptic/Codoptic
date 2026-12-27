/**
 * `codoptic exec --no-server` runs the same route handlers the server would, in this process, so no server has to be
 * started. The headless client still talks through fetch, so the run, the approval decline, the cancel and the validation
 * gate follow the same code path as over HTTP. Only the routes the headless client uses are answered, and any other
 * address is refused, so nothing leaves this process.
 */
export const IN_PROCESS_ORIGIN = 'http://in-process.codoptic';

type Handler = (req: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
/** A route module exports the method it serves: the agent route only POST, the skills list only GET. */
type RouteModule = Partial<Record<'GET' | 'POST', unknown>>;

interface InProcessRoute {
  method: 'GET' | 'POST';
  path: RegExp;
  load: () => Promise<RouteModule>;
  params?: (match: RegExpExecArray) => Record<string, string>;
}

// The route modules are loaded on first use, so a run that talks to a server never loads them.
const ROUTES: InProcessRoute[] = [
  { method: 'POST', path: /^\/api\/code-space\/agent$/, load: () => import('../../../app/api/code-space/agent/route') },
  { method: 'POST', path: /^\/api\/code-space\/runs\/validate$/, load: () => import('../../../app/api/code-space/runs/validate/route') },
  {
    method: 'POST',
    path: /^\/api\/code-space\/tool-calls\/([^/]+)\/reject$/,
    load: () => import('../../../app/api/code-space/tool-calls/[toolCallId]/reject/route'),
    params: (match) => ({ toolCallId: decodeURIComponent(match[1]!) }),
  },
  {
    method: 'POST',
    path: /^\/api\/code-space\/runs\/([^/]+)\/cancel$/,
    load: () => import('../../../app/api/code-space/runs/[runId]/cancel/route'),
    params: (match) => ({ runId: decodeURIComponent(match[1]!) }),
  },
  { method: 'GET', path: /^\/api\/code-space\/skills\/pending$/, load: () => import('../../../app/api/code-space/skills/pending/route') },
];

/** A fetch that answers the headless client's routes by calling the route handlers directly. It never opens a network connection. */
export function createInProcessFetch(): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(href);
    if (url.origin !== IN_PROCESS_ORIGIN) throw new Error(`The in-process run only answers ${IN_PROCESS_ORIGIN}, not ${url.origin}.`);
    const method = (init?.method ?? 'GET').toUpperCase();
    for (const route of ROUTES) {
      if (route.method !== method) continue;
      const match = route.path.exec(url.pathname);
      if (!match) continue;
      const request = new Request(url, { method, headers: init?.headers, body: init?.body, signal: init?.signal ?? undefined });
      // The route table pairs each path with the method its module exports; NextRequest is only a typing difference, not a behaviour.
      const handler = (await route.load())[route.method] as Handler | undefined;
      if (!handler) break;
      return handler(request, { params: Promise.resolve(route.params?.(match) ?? {}) });
    }
    return Response.json({ error: `No in-process route for ${method} ${url.pathname}` }, { status: 404 });
  }) as typeof fetch;
}
