import { PROVIDER_LABEL, configuredProviderIds } from '@/lib/health/providers';

export const runtime = 'nodejs';

/**
 * Which model providers have a key in this server's environment. A GET that reads set-up state only: it returns names,
 * never a key, and sends no request to a provider. The terminal doctor asks this, because the POST health route needs the
 * browser (the API token alone cannot spend model tokens).
 */
export async function GET() {
  return Response.json({
    providers: configuredProviderIds(process.env).map((id) => ({ id, label: PROVIDER_LABEL[id] })),
  });
}
