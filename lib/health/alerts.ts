import { mailAccount, readAlertSecrets, readAlertSettings, type AlertSecrets, type AlertSettings, type MailAccount } from '@/lib/alerts/settings';
import type { HealthResult } from './types';

const CHECK_TIMEOUT_MS = 10_000;

export interface EmailDeps {
  settings: () => Promise<AlertSettings>;
  secrets: () => Promise<AlertSecrets>;
  account: (settings: AlertSettings, secrets: AlertSecrets) => MailAccount | null;
  /** Connects and signs in, as nodemailer's verify does. It never sends a message. */
  verify: (account: MailAccount) => Promise<void>;
}

export const defaultEmailDeps: EmailDeps = {
  settings: readAlertSettings,
  secrets: readAlertSecrets,
  account: (settings, secrets) => mailAccount(settings, secrets),
  verify: async (account) => {
    const { createTransport } = await import('nodemailer');
    const transport = createTransport({
      host: account.host,
      port: account.port,
      secure: account.port === 465,
      requireTLS: account.port !== 465,
      auth: { user: account.user, pass: account.password },
      tls: { minVersion: 'TLSv1.2' },
      connectionTimeout: CHECK_TIMEOUT_MS,
      greetingTimeout: CHECK_TIMEOUT_MS,
      socketTimeout: CHECK_TIMEOUT_MS,
    });
    try {
      await transport.verify();
    } finally {
      transport.close();
    }
  },
};

/** The alert mailbox signs in. Nothing is sent: verify stops after the server accepts the password. */
export async function checkEmailSignIn(deps: EmailDeps = defaultEmailDeps): Promise<HealthResult> {
  const base = { id: 'email', name: 'Email sign-in' };
  const settings = await deps.settings();
  if (!settings.email.enabled) {
    return { ...base, status: 'ok', found: 'Email alerts are off, so the mailbox is not checked.', fix: null };
  }
  const account = deps.account(settings, await deps.secrets());
  if (!account) {
    return {
      ...base,
      status: 'failed',
      found: 'Email alerts are on, but no mailbox is set up to send from.',
      fix: 'Enter the mailbox and its app password in Settings, or set TIC_EMAIL_ADDRESS and TIC_EMAIL_APP_PASSWORD in .env.local.',
    };
  }
  try {
    await deps.verify(account);
    return { ...base, status: 'ok', found: 'The mail server accepted the sign-in. No message was sent.', fix: null };
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'EAUTH') {
      return { ...base, status: 'failed', found: 'The mail server refused the sign-in.', fix: 'Check the user name and app password in Settings, or in .env.local.' };
    }
    return {
      ...base,
      status: 'failed',
      found: 'Could not reach the mail server, or it did not answer in time.',
      fix: 'Check the server name and port in Settings, and your internet connection.',
    };
  }
}

export interface NtfyDeps {
  settings: () => Promise<AlertSettings>;
  /** A GET only. The check never posts a message to ntfy. */
  fetch: (url: string, init: { redirect: 'error'; signal: AbortSignal }) => Promise<Response>;
}

export const defaultNtfyDeps: NtfyDeps = {
  settings: readAlertSettings,
  fetch: (url, init) => fetch(url, init),
};

/** The ntfy server answers its health endpoint. Topic and token are not used, so nothing reaches a phone. */
export async function checkNtfy(deps: NtfyDeps = defaultNtfyDeps): Promise<HealthResult> {
  const base = { id: 'ntfy', name: 'Phone alerts (ntfy)' };
  const settings = await deps.settings();
  if (!settings.ntfy.enabled) {
    return { ...base, status: 'ok', found: 'Phone alerts are off, so the ntfy server is not checked.', fix: null };
  }
  const server = settings.ntfy.server.endsWith('/') ? settings.ntfy.server : `${settings.ntfy.server}/`;
  try {
    const response = await deps.fetch(new URL('v1/health', server).toString(), { redirect: 'error', signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    if (!response.ok) {
      return { ...base, status: 'failed', found: `The ntfy server answered HTTP ${response.status}.`, fix: 'Check the server address in Settings.' };
    }
    const body = (await response.json().catch(() => null)) as { healthy?: boolean } | null;
    if (body?.healthy === false) {
      return { ...base, status: 'failed', found: 'The ntfy server reports that it is not healthy.', fix: 'Try the ntfy server later, or choose another server in Settings.' };
    }
    return { ...base, status: 'ok', found: 'The ntfy server is reachable. No message was sent.', fix: null };
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return {
      ...base,
      status: 'failed',
      found: timedOut ? 'The ntfy server did not answer in time.' : 'Could not reach the ntfy server.',
      fix: 'Check the server address in Settings and your internet connection.',
    };
  }
}
