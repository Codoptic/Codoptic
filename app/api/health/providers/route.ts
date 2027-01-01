import { getDefaultProvider } from '@/lib/agent/providers';
import { PROVIDER_LABEL, configuredProviderIds } from '@/lib/health/providers';

export const runtime = 'nodejs';

/**
 * Which model providers have a key in this server's environment, and which one the server uses when a run names none. A GET
 * that reads set-up state only: it returns names, never a key, and sends no request to a provider. The terminal doctor and
 * `codoptic exec` ask this, because the POST health route needs the browser (the API token alone cannot spend model tokens).
 */
export async function GET() {
  return Response.json({
    providers: configuredProviderIds(process.env).map((id) => ({ id, label: PROVIDER_LABEL[id] })),
    defaultProvider: getDefaultProvider(),
  });
}
