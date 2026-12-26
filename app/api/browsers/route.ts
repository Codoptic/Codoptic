import { NextResponse } from 'next/server';
import { z } from 'zod';
import { browsersView, connectBrowser, disconnectBrowser, openExtensionsPage, saveBrowserSettings, showExtensionFolder } from '@/lib/browser-bridge/install';
import { addLogin, listLogins, removeLogin } from '@/lib/browser-bridge/logins';
import { pickDriver, readSettled } from '@/lib/browser-bridge/session';
import { BROWSER_IDS, BrowserError, type TabBrief } from '@/lib/browser-bridge/types';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const Browser = z.enum(BROWSER_IDS);
const Body = z.discriminatedUnion('do', [
  z.object({ do: z.literal('connect'), browser: Browser }),
  z.object({ do: z.literal('disconnect'), browser: Browser }),
  z.object({ do: z.literal('default'), browser: Browser }),
  z.object({ do: z.literal('openExtensions'), browser: z.enum(['chrome', 'edge', 'brave']) }),
  z.object({ do: z.literal('showFolder') }),
  z.object({ do: z.literal('test'), browser: Browser }),
  z.object({ do: z.literal('saveLogin'), site: z.string().trim().min(1).max(300), user: z.string().trim().min(1).max(200).regex(/^[^\r\n]+$/), password: z.string().min(1).max(500) }),
  z.object({ do: z.literal('removeLogin'), id: z.string().max(40) }),
]);

/** Which browsers are here, set up and connected. The proxy asks for the page's own approval cookie on this route. */
export async function GET() {
  return NextResponse.json(shown());
}

/** The sign-ins are listed by site and user. Their passwords never leave the Keychain through here. */
const shown = () => ({ ...browsersView(), logins: listLogins() });

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const body = parsed.data;
  try {
    if (body.do === 'connect') connectBrowser(body.browser);
    if (body.do === 'disconnect') disconnectBrowser(body.browser);
    if (body.do === 'default') saveBrowserSettings({ defaultBrowser: body.browser });
    if (body.do === 'openExtensions') await openExtensionsPage(body.browser);
    if (body.do === 'showFolder') await showExtensionFolder();
    if (body.do === 'saveLogin') {
      const problem = await addLogin(body.site, body.user, body.password).then(() => null, (error: Error) => error.message);
      if (problem) return NextResponse.json({ error: problem }, { status: 409 });
    }
    if (body.do === 'removeLogin') await removeLogin(body.id);
    if (body.do === 'test') {
      // A page made for examples: opened, read and closed again, which is everything the agent may do unasked.
      const driver = pickDriver(body.browser);
      const tab = await driver.call<TabBrief>('open', { url: 'https://example.com/' });
      const view = await readSettled(driver, tab.tabId).finally(() => driver.call('close', { tabId: tab.tabId }).catch(() => undefined));
      return NextResponse.json({ ...shown(), message: `It works: opened and read "${view.tab.title}", then closed it.` });
    }
    return NextResponse.json(shown());
  } catch (error) {
    const known = error instanceof BrowserError;
    if (!known) console.error('[browsers]', error);
    return NextResponse.json({ error: known ? error.message : 'That did not work. Check that the browser is installed, then try again.' }, { status: known ? 409 : 500 });
  }
}
