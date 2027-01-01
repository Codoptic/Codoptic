/**
 * Approval authority for tool calls (audit API-H1).
 *
 * The per-launch API token is a file the agent's own shell can read, so it cannot also be the credential
 * that approves the agent's calls. Approval routes need a second secret, the approval nonce:
 *
 * - it is random per launch and kept in memory only, never written to a file, a store, an event or a response
 *   body. The agent's shell has no way to read it;
 * - the browser receives it as an HttpOnly, SameSite=strict cookie on a page load (proxy.ts);
 * - an approval request must also say it came from the same origin (`Sec-Fetch-Site: same-origin`, which a
 *   browser sets on its own page's fetches and which the guard refuses from other sites).
 *
 * This is not a sandbox. A process running as the same user can forge the headers and fetch a page to get the cookie, so
 * the nonce is not secret from the agent's own shell. What stops it is the network: when the shell sandbox is on, it cannot
 * connect to this port (sandboxRuntime.ts), and the agent's browser cannot resolve it (ownServer.ts). With the sandbox off
 * nothing stops a command from doing this, so that case is a known gap, not a guarantee.
 */
import { randomBytes } from 'node:crypto';
import { safeEqual } from './apiToken';

export const APPROVAL_COOKIE = 'codoptic_approval';

const SLOT = Symbol.for('codoptic.approvalNonce');
type Holder = { [SLOT]?: string };

/** The approval nonce. Created in memory on first use; deliberately never written anywhere. */
export function getApprovalNonce(): string {
  const holder = globalThis as Holder;
  if (!holder[SLOT]) holder[SLOT] = randomBytes(32).toString('base64url');
  return holder[SLOT];
}

/** Routes that decide a parked tool call. Any future trust or enablement decision goes here too. */
// The permission rules decide what runs without asking, so changing them is an approval decision too.
// Schedules too: one is saved with the access it runs with, and starts with nobody watching.
// Connecting a browser or turning Mac apps on gives the agent what the person is signed in to.
// Tool servers: adding, turning off or removing one changes what the agent can reach, and signing in or out gives or takes its access.
// The Plugins page is the same decision for both agents: connecting an app approves it for every project, and a permission sets what it may do.
// Its route is listed by name so the approval cookie covers each write.
// Alert settings too: whoever sets the alert address can approve by email. Phone access for the same reason.
// The phone's settings pages change the same things as the laptop's, so their writes need the same second secret.
const APPROVAL_ROUTE = /^\/api\/(code-space\/(tool-calls\/[^/]+\/approve|projects\/[^/]+\/permissions|permission-rules|access|skills\/pending\/decision|learning\/decision|memories(\/undo)?|schedules(\/[^/]+(\/run)?)?|mcp\/(connect|signout|servers|plugins))|alerts\/(settings|test)|analytics\/budgets|search\/(settings|keys)|browsers|plugins|mac-control|ask-key|remote|settings\/terminal-approval|phone\/(act|start|push|research\/[^/]{1,200}\/(resume|followup)|settings\/(models|keys|alerts|schedules|tools)|analytics\/budgets))$/;

export function requiresApprovalAuthority(pathname: string): boolean {
  return APPROVAL_ROUTE.test(pathname);
}

/**
 * What the command line and other agents (lib/code-space/cli, lib/mcp-server) may do with the token alone: start a run, talk to it,
 * stop it, answer its check of changes and put back its files. None of these decides what a run is allowed to do.
 */
// Declining a parked call grants nothing, so the token alone may do it (V4 point 1). Approving needs the nonce or the terminal secret.
const TOKEN_WRITE = /^\/api\/code-space\/(agent|runs\/(start|validate|[^/]+\/(cancel|steer))|checkpoints\/by-run\/[^/]+\/restore|tool-calls\/[^/]+\/reject)$/;

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Every write under /api needs the approval nonce unless it is on the short list above, so a route added later is covered by
 * default. The page holds the nonce, so no page action loses a power.
 */
export function requiresApprovalNonce(method: string, pathname: string): boolean {
  return requiresApprovalAuthority(pathname) || (WRITE_METHODS.has(method.toUpperCase()) && !TOKEN_WRITE.test(pathname));
}

function readCookie(cookie: string | null | undefined, name: string): string {
  for (const part of (cookie ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return '';
}

export interface ApprovalInput {
  cookie?: string | null;
  secFetchSite?: string | null;
}

export interface ApprovalCheck {
  ok: boolean;
  reason?: string;
}

export function checkApprovalAuthority(input: ApprovalInput, expected = getApprovalNonce()): ApprovalCheck {
  if (input.secFetchSite?.trim().toLowerCase() !== 'same-origin') {
    return { ok: false, reason: 'This must come from the Codoptic page in your browser.' };
  }
  const presented = readCookie(input.cookie, APPROVAL_COOKIE);
  if (!presented || !safeEqual(presented, expected)) {
    return { ok: false, reason: 'This decision must come from the Codoptic page in your browser. Reload the page and try again.' };
  }
  return { ok: true };
}
