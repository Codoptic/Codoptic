import { startRemoteConnect } from '@/lib/code-space/runtime/mcp/remoteConnect';
import { defaultConnectDeps } from '../tools/connectServer';

/**
 * Sign in to a remote server in the person's own browser. Code Space's authorisation opens nothing itself: it returns the
 * address the person opens, and the token comes back to this Mac through a local listener. Tic never sees the password.
 */
export type SignInResult = { ok: true; url: string | null; text: string } | { ok: false; reason: string };

export async function startSignIn(name: string): Promise<SignInResult> {
  const deps = defaultConnectDeps();
  const started = await startRemoteConnect({ root: deps.root, serverName: name, userFile: deps.file });
  if (!started.ok) return { ok: false, reason: started.message };
  if (started.alreadyAuthorized || !started.authorizationUrl) {
    return { ok: true, url: null, text: `${name} is already signed in.` };
  }
  return { ok: true, url: started.authorizationUrl, text: `Open the page to sign in to ${name}. You sign in there yourself; Tic never sees your password.` };
}
