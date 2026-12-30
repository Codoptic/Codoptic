import { listTrash } from '@/lib/codesign/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Designs in the trash, which can be restored. */
export async function GET() {
  return Response.json({ designs: await listTrash() });
}
