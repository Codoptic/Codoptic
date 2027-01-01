/**
 * The Microsoft 365 apps Codoptic can use and the delegated permissions each asks for (Microsoft Graph). One sign-in, one switch per app.
 *
 * Facts, read from Microsoft's own pages on 1 January 2027 (the page's own updated date is in brackets). Where a fact is not on the page
 * it is written "not verified", never guessed.
 *  - Permissions reference, https://learn.microsoft.com/en-us/graph/permissions-reference [updated 24 December 2026]:
 *      Mail.Read, Mail.ReadWrite, Mail.Send: admin consent required "No"; "available for consent in personal Microsoft accounts".
 *      Files.Read.All, Files.ReadWrite: "No"; available for personal accounts.
 *      Sites.Read.All: "No"; available for personal accounts.
 *      User.Read: "No"; available for personal accounts.
 *      Calendars.ReadWrite: "No" (users can consent). Personal-account note: the page says it is available for consent (first read; not re-checked).
 *      Chat.Read: "No" (users can consent). Personal-account note: not verified (no note found on the page).
 *      ChatMessage.Send: "No". Personal-account note: not verified (none found on the page).
 *      ChannelMessage.Read.All: "Yes" (an administrator must consent). Personal-account note: not verified.
 *  - Scopes and permissions, https://learn.microsoft.com/en-us/entra/identity-platform/scopes-oidc [updated 5 December 2026]:
 *      offline_access must be asked for to get a refresh token on the v2.0 endpoint; the refresh token "is typically valid for 90 days".
 *      The page says an administrator must consent to admin-restricted permissions, and that organisational users see a "not authorized to
 *      consent" error for them. Whether offline_access itself needs an administrator: not verified (no statement on the page).
 *  - Redirect URI best practices, https://learn.microsoft.com/en-us/entra/identity-platform/reply-url [updated 18 December 2026]:
 *      "Localhost exceptions": "the port component (for example, :5001 or :443) is ignored for the purposes of matching a localhost
 *      redirect URI". "http://localhost" is valid; "http://127.0.0.1" is not in the portal and needs the manifest (replyUrlsWithType). So
 *      Codoptic sends http://localhost:PORT/ and the app is registered as "Mobile and desktop applications" with http://localhost.
 *      The page's error example: AADSTS50011 "The reply URL specified in the request does not match the reply URLs configured".
 *  - Not verified on any page read: the exact error codes for "needs an administrator" and "wrong tenant" and "clock wrong"; the words in
 *    lib/microsoft/signIn.ts for them are Codoptic's own and are tested with the stand-in only.
 */

export const APPS = ['mail', 'calendar', 'teams', 'channels', 'files'] as const;
export type MicrosoftAppId = (typeof APPS)[number];

export interface MicrosoftPermission {
  /** The Graph permission name, as sent in the scope parameter. */
  scope: string;
  /** Admin consent as the permissions reference prints it for delegated use. */
  adminConsent: 'no' | 'yes';
  /** The page's personal-account note: true, false, or 'not verified'. */
  personal: boolean | 'not verified';
  /** The page and its date, for the code reader and the set-up copy. */
  page: string;
}

const GRAPH = 'https://graph.microsoft.com/';
const REF = 'permissions-reference, 24 December 2026';

export const PERMISSIONS: Record<string, MicrosoftPermission> = {
  'Mail.Read': { scope: 'Mail.Read', adminConsent: 'no', personal: true, page: REF },
  'Mail.ReadWrite': { scope: 'Mail.ReadWrite', adminConsent: 'no', personal: true, page: REF },
  'Mail.Send': { scope: 'Mail.Send', adminConsent: 'no', personal: true, page: REF },
  'Calendars.ReadWrite': { scope: 'Calendars.ReadWrite', adminConsent: 'no', personal: true, page: REF },
  'Chat.Read': { scope: 'Chat.Read', adminConsent: 'no', personal: 'not verified', page: REF },
  'ChatMessage.Send': { scope: 'ChatMessage.Send', adminConsent: 'no', personal: 'not verified', page: REF },
  'ChannelMessage.Read.All': { scope: 'ChannelMessage.Read.All', adminConsent: 'yes', personal: 'not verified', page: REF },
  'Files.ReadWrite': { scope: 'Files.ReadWrite', adminConsent: 'no', personal: true, page: REF },
  'Sites.Read.All': { scope: 'Sites.Read.All', adminConsent: 'no', personal: true, page: REF },
  'User.Read': { scope: 'User.Read', adminConsent: 'no', personal: true, page: REF },
};

export interface MicrosoftAppScopes {
  label: string;
  /** Delegated permissions the app asks for (short names; Graph's resource is added). */
  permissions: readonly string[];
  /** Off until the person turns it on. Channels is off and behind its administrator note. */
  onByDefault: boolean;
  /** True when one of its permissions needs an administrator to consent. */
  needsAdmin: boolean;
}

export const MICROSOFT_APPS: Record<MicrosoftAppId, MicrosoftAppScopes> = {
  mail: { label: 'Outlook mail', permissions: ['Mail.ReadWrite', 'Mail.Send'], onByDefault: false, needsAdmin: false },
  calendar: { label: 'Outlook calendar', permissions: ['Calendars.ReadWrite'], onByDefault: false, needsAdmin: false },
  teams: { label: 'Teams chats', permissions: ['Chat.Read', 'ChatMessage.Send'], onByDefault: false, needsAdmin: false },
  channels: { label: 'Teams channels (needs an administrator)', permissions: ['ChannelMessage.Read.All'], onByDefault: false, needsAdmin: true },
  files: { label: 'OneDrive and SharePoint', permissions: ['Files.ReadWrite', 'Sites.Read.All'], onByDefault: false, needsAdmin: false },
};

/** Always asked for: the sign-in itself and the person's own name and address. */
export const BASE_PERMISSIONS = ['User.Read', 'offline_access'] as const;

/** Full scope strings for the apps given, each once. Graph's resource is named in full, so an app's scope is never ambiguous. */
export function scopesFor(apps: readonly MicrosoftAppId[]): string[] {
  const names = [...BASE_PERMISSIONS, ...apps.flatMap((app) => MICROSOFT_APPS[app].permissions)];
  return [...new Set(names.map((name) => (name === 'offline_access' ? name : `${GRAPH}${name}`)))];
}

/** The apps a switch set turns on. Absent switches take the default, which is off for every app. */
export function appsOn(switches?: Partial<Record<MicrosoftAppId, boolean>>): MicrosoftAppId[] {
  return APPS.filter((app) => (switches?.[app] ?? MICROSOFT_APPS[app].onByDefault) === true);
}

/** Switched-on apps whose permissions are not all in the granted list. Only these need a new sign-in. */
export function appsNeedingSignIn(granted: readonly string[], apps: readonly MicrosoftAppId[]): MicrosoftAppId[] {
  const have = new Set(granted.map((scope) => scope.replace(GRAPH, '')));
  return apps.filter((app) => MICROSOFT_APPS[app].permissions.some((name) => !have.has(name)));
}
