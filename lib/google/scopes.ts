/**
 * The six Google apps Codoptic can use, and the OAuth scopes each one asks for.
 *
 * Every scope is a separate switch on the Google card. A switched-on app asks Google only for the scopes it adds (include_granted_scopes),
 * and a switched-off app is never asked for again. Checked 1 January 2027 against developers.google.com/identity/protocols/oauth2/scopes
 * (scope URLs and Sheets/Slides/Docs request shapes), and the verification FAQ at support.google.com/cloud/answer/13463817.
 *
 * Labels (sensitive, restricted) as Google prints them on its own pages on that date:
 *  - gmail.send: "sensitive" (support.google.com/cloud/answer/13463817, 1 January 2027).
 *  - mail.google.com (IMAP/SMTP): "restricted" (same page). Codoptic does not ask for it.
 *  - Every other scope below: label NOT VERIFIED. The scope tables and verification pages did not print a label for it. The owner reads it on
 *    the Data Access page of their Google Cloud project, and the set-up steps say so.
 *
 * Today's sign-in (four scopes: gmail.readonly, gmail.compose, calendar.events, drive.readonly) is exactly what the first three apps
 * ask for, so an existing Tic sign-in keeps every scope it has. The Docs, Sheets and Slides reads also accept drive.readonly
 * (documents.get, spreadsheets.values.get, presentations.get, checked 1 January 2027), so an existing sign-in can read them
 * without asking again; their own narrower scopes are asked for when the switch is turned on.
 */

export const APPS = ['gmail', 'calendar', 'drive', 'docs', 'sheets', 'slides', 'files'] as const;
export type AppId = (typeof APPS)[number];

export interface AppScopes {
  /** The human name on the card. */
  label: string;
  scopes: readonly string[];
  /** The apps the person has switched on by default. Docs, Sheets and Slides are off until the person turns them on. */
  onByDefault: boolean;
  /** Google's label for the strictest scope in the list, or 'not verified'. */
  googleLabel: 'sensitive' | 'not verified';
  /** The Google page the scope was read from. */
  source: string;
}

const G = 'https://www.googleapis.com/auth/';

export const GOOGLE_APPS: Record<AppId, AppScopes> = {
  gmail: {
    label: 'Gmail',
    scopes: [`${G}gmail.readonly`, `${G}gmail.compose`],
    onByDefault: true,
    googleLabel: 'not verified',
    source: 'developers.google.com/identity/protocols/oauth2/scopes (Gmail API section), checked 1 January 2027',
  },
  calendar: {
    label: 'Google Calendar',
    scopes: [`${G}calendar.events`],
    onByDefault: true,
    googleLabel: 'not verified',
    source: 'developers.google.com/identity/protocols/oauth2/scopes (Calendar API section), checked 1 January 2027',
  },
  drive: {
    label: 'Drive',
    scopes: [`${G}drive.readonly`],
    onByDefault: true,
    googleLabel: 'not verified',
    source: 'developers.google.com/identity/protocols/oauth2/scopes (Drive API section), checked 1 January 2027',
  },
  docs: {
    label: 'Docs',
    scopes: [`${G}documents.readonly`],
    onByDefault: false,
    googleLabel: 'not verified',
    source: 'developers.google.com/identity/protocols/oauth2/scopes (Docs API section); documents.get, checked 1 January 2027',
  },
  sheets: {
    label: 'Sheets',
    scopes: [`${G}spreadsheets.readonly`],
    onByDefault: false,
    googleLabel: 'not verified',
    source: 'developers.google.com/identity/protocols/oauth2/scopes (Sheets API section); spreadsheets.values.get, checked 1 January 2027',
  },
  files: {
    label: 'Make and edit files',
    // drive.file: only files Codoptic made, or the person picked. Google accepts it for every create and write call below
    // (documents.create and batchUpdate, spreadsheets.create and values.update, presentations.create and batchUpdate;
    // the create and update pages list drive.file, checked 1 January 2027).
    scopes: [`${G}drive.file`],
    onByDefault: false,
    googleLabel: 'not verified',
    source: 'developers.google.com/identity/protocols/oauth2/scopes (drive.file); documents.create, spreadsheets.create, presentations.create, values.update, batchUpdate pages, checked 1 January 2027',
  },
  slides: {
    label: 'Slides',
    scopes: [`${G}presentations.readonly`],
    onByDefault: false,
    googleLabel: 'not verified',
    source: 'developers.google.com/identity/protocols/oauth2/scopes (Slides API section); presentations.get, checked 1 January 2027',
  },
};

/** The scopes for the apps a person has switched on. Each scope appears once. */
export function scopesFor(apps: readonly AppId[]): string[] {
  return [...new Set(apps.flatMap((app) => GOOGLE_APPS[app].scopes))];
}

/** The apps a switch set turns on. An absent switch takes the default: the original three are on, the rest are off. */
export function appsOn(switches?: Partial<Record<AppId, boolean>>): AppId[] {
  return APPS.filter((app) => (switches?.[app] ?? GOOGLE_APPS[app].onByDefault) === true);
}

/** The scopes of today's Tic sign-in, in the order they were first asked for. */
export const ORIGINAL_SCOPES = scopesFor(['gmail', 'calendar', 'drive']);

/**
 * The switched-on apps whose scopes are not all in the sign-in Google gave. Only these ask for a new sign-in: an app already granted
 * keeps working, and a switched-off app is not asked for at all.
 */
export function appsNeedingSignIn(granted: readonly string[], apps: readonly AppId[]): AppId[] {
  const have = new Set(granted);
  return apps.filter((app) => GOOGLE_APPS[app].scopes.some((scope) => !have.has(scope)));
}

/** The app a Google address belongs to, so a refusal can name the switch. Uploads are the Make and edit files app. */
export function appForUrl(url: string): AppId | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const host = parsed.hostname;
  if (host === 'gmail.googleapis.com') return 'gmail';
  if (host === 'calendar.googleapis.com' || parsed.pathname.startsWith('/calendar/')) return 'calendar';
  if (host === 'docs.googleapis.com') return 'docs';
  if (host === 'sheets.googleapis.com') return 'sheets';
  if (host === 'slides.googleapis.com') return 'slides';
  if (parsed.pathname.startsWith('/upload/drive/')) return 'files';
  if (parsed.pathname.startsWith('/drive/')) return 'drive';
  return undefined;
}
