import { NextResponse, type NextRequest } from 'next/server';
import { checkLocalRequest } from '@/lib/security/requestGuard';
import { API_TOKEN_COOKIE, API_TOKEN_HEADER, getApiToken, isAuthorised } from '@/lib/security/apiToken';
import {
  APPROVAL_COOKIE,
  checkApprovalAuthority,
  getApprovalNonce,
  requiresApprovalNonce,
} from '@/lib/security/approvalAuthority';
import { TERMINAL_APPROVAL_HEADER, terminalApprovalAllows } from '@/lib/security/terminalApproval';

// Every API route is local-only, same-origin only (lib/security/requestGuard.ts) and needs the
// per-launch token (lib/security/apiToken.ts). Decisions that approve tool calls also need the approval
// nonce, which the agent's shell cannot read (lib/security/approvalAuthority.ts). Page loads hand the browser both.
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
    if (requiresApprovalNonce(req.method, req.nextUrl.pathname)) {
      // The API token alone cannot change anything: a shell can read the token file (audit API-H1, F-08).
      const approval = checkApprovalAuthority({
        cookie: req.headers.get('cookie'),
        secFetchSite: req.headers.get('sec-fetch-site'),
      });
      // The terminal and editors approve with their own secret, on the one approve route (V4 point 1). Nothing else takes it.
      const terminal = !approval.ok && terminalApprovalAllows(req.nextUrl.pathname, req.headers.get(TERMINAL_APPROVAL_HEADER));
      if (!approval.ok && !terminal) {
        return NextResponse.json({ error: { code: 'approval_refused', message: approval.reason } }, { status: 403 });
      }
    }
    if (!hasReadableSegments(req.nextUrl.pathname)) {
      return NextResponse.json({ error: { code: 'bad_request', message: 'That address holds an id that is not valid.' } }, { status: 400 });
    }
    return NextResponse.next();
  }

  // Page navigation: give a same-origin browser its token and its approval nonce. Cross-site loads and foreign hosts get nothing.
  const response = NextResponse.next();
  const dest = req.headers.get('sec-fetch-dest');
  // Only a browser's document request counts. A client that sends no Fetch Metadata and asks for HTML is a command, and gets no cookie.
  const isDocument = dest === 'document';
  // A page of this app that outlived a server restart asks for the new token (lib/client/renewAccess.ts). A reload would give it the same.
  const isRenewal = req.headers.get('x-codoptic-renew') === '1' && req.headers.get('sec-fetch-site') === 'same-origin' && dest === 'empty';
  if (guard.ok && (isDocument || isRenewal)) {
    const secure = req.nextUrl.protocol === 'https:';
    response.cookies.set(API_TOKEN_COOKIE, getApiToken(), { httpOnly: true, sameSite: 'strict', path: '/', secure });
    response.cookies.set(APPROVAL_COOKIE, getApprovalNonce(), { httpOnly: true, sameSite: 'strict', path: '/', secure });
  }
  return response;
}

/** Ids in an address become file names, so one that cannot be a file name is refused here for every route. */
function hasReadableSegments(pathname: string): boolean {
  return pathname.split('/').every((segment) => {
    try {
      // Routes decode an id once more than the address does, so what they will read is checked too.
      const read = decodeURIComponent(decodeURIComponent(segment));
      return read.length <= 200 && !read.includes('\0');
    } catch {
      return false;
    }
  });
}

export const config = {
  matcher: ['/api/:path*', '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|map|woff2?)$).*)'],
};
