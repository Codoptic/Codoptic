import { NextResponse, type NextRequest } from 'next/server';
import { checkLocalRequest } from '@/lib/security/requestGuard';

// Every API route is local-only and same-origin only (see lib/security/requestGuard.ts).
export function middleware(req: NextRequest) {
  const result = checkLocalRequest({
    method: req.method,
    host: req.headers.get('host'),
    origin: req.headers.get('origin'),
    secFetchSite: req.headers.get('sec-fetch-site'),
    allowedHosts: process.env.CODOPTIC_ALLOWED_HOSTS,
  });
  if (!result.ok) {
    return NextResponse.json({ error: { code: 'forbidden_origin', message: result.reason } }, { status: result.status ?? 403 });
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/api/:path*'],
};
