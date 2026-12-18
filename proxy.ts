import { NextResponse, type NextRequest } from 'next/server';
import { checkLocalRequest } from '@/lib/security/requestGuard';
import { API_TOKEN_COOKIE, API_TOKEN_HEADER, getApiToken, isAuthorised } from '@/lib/security/apiToken';

// Every API route is local-only, same-origin only (lib/security/requestGuard.ts) and needs the
// per-launch token (lib/security/apiToken.ts). Page loads hand the browser its token cookie.
export function proxy(req: NextRequest) {
  const guard = checkLocalRequest({
    method: req.method,
    host: req.headers.get('host'),
    origin: req.headers.get('origin'),
    secFetchSite: req.headers.get('sec-fetch-site'),
    allowedHosts: process.env.CODOPTIC_ALLOWED_HOSTS,
  });
  const isApi = req.nextUrl.pathname.startsWith('/api/');

  if (isApi) {
    if (!guard.ok) {
      return NextResponse.json({ error: { code: 'forbidden_origin', message: guard.reason } }, { status: guard.status ?? 403 });
    }
    const authorised = isAuthorised({
      cookie: req.headers.get('cookie'),
      authorization: req.headers.get('authorization'),
      tokenHeader: req.headers.get(API_TOKEN_HEADER),
    });
    if (!authorised) {
      return NextResponse.json(
        { error: { code: 'unauthorized', message: 'Missing or invalid Codoptic API token. Reload the page, or send the token from .codoptic-cache/api-token as a Bearer header.' } },
        { status: 401 },
      );
    }
    return NextResponse.next();
  }

  // Page navigation: give a same-origin browser its token. Cross-site loads and foreign hosts get nothing.
  const response = NextResponse.next();
  const dest = req.headers.get('sec-fetch-dest');
  const isDocument = dest === 'document' || (!dest && (req.headers.get('accept') ?? '').includes('text/html'));
  if (guard.ok && isDocument) {
    response.cookies.set(API_TOKEN_COOKIE, getApiToken(), { httpOnly: true, sameSite: 'strict', path: '/', secure: req.nextUrl.protocol === 'https:' });
  }
  return response;
}

export const config = {
  matcher: ['/api/:path*', '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|map|woff2?)$).*)'],
};
