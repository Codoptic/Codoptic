import { resolveProviderApiKey } from '@/lib/agent/providers';
import { ProviderIdSchema } from '@/lib/agent/providers/schema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The providers this server holds a key for, by id, so Settings can say which will answer. Never the key or any part of it. */
export async function GET() {
  return Response.json({ providers: ProviderIdSchema.options.filter((id) => id !== 'local' && resolveProviderApiKey(id) !== '') });
}
