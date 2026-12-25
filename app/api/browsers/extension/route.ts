import { extensionVersion, extensionZip } from '@/lib/browser-bridge/install';

export const runtime = 'nodejs';

/** The extension as a download. It holds no key or address: it can only talk to a Codoptic on the same computer. */
export async function GET() {
  return new Response(new Uint8Array(extensionZip()), { headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="codoptic-extension-${extensionVersion()}.zip"` } });
}
