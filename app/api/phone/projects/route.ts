import { phoneProjects } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  return Response.json({ projects: (await phoneProjects()).map(({ id, name, folder }) => ({ id, name, folder })) });
}
