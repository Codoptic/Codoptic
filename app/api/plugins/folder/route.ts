import { chooseFolderOnMac } from '@/lib/plugins/macFolder';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Opens the Mac's folder chooser for an app's folder field. A write: the proxy checks the approval cookie and the same origin. */
export async function POST() {
  const answer = await chooseFolderOnMac();
  return Response.json(answer, { status: answer.ok ? 200 : 409, headers: { 'cache-control': 'no-store' } });
}
