/**
 * Shares a design as a PDF through the system share sheet, when the browser has one that can take files. Without one, or when
 * the person does not share, nothing is sent anywhere: the caller can open the export menu instead.
 */
import { requestExport } from './exportClient';

export type ShareOutcome =
  | { status: 'shared' }
  | { status: 'cancelled' }
  | { status: 'unsupported' }
  | { status: 'failed'; message: string };

export interface ShareEnv {
  share?: (data: ShareData) => Promise<void>;
  canShare?: (data: ShareData) => boolean;
}

export async function shareDesign(designId: string, title: string, env: ShareEnv = browserShareEnv()): Promise<ShareOutcome> {
  if (!env.share || !env.canShare) return { status: 'unsupported' };
  const made = await requestExport(designId, 'pdf', undefined);
  if (!made.ok) return made.cancelled ? { status: 'cancelled' } : { status: 'failed', message: made.error };
  const file = new File([made.blob], made.filename, { type: 'application/pdf' });
  const data: ShareData = { files: [file], title };
  if (!env.canShare(data)) return { status: 'unsupported' };
  try {
    await env.share(data);
    return { status: 'shared' };
  } catch (error) {
    // Closing the share sheet is not a failure.
    if (error instanceof DOMException && error.name === 'AbortError') return { status: 'cancelled' };
    return { status: 'failed', message: 'The design could not be shared. Export it instead.' };
  }
}

function browserShareEnv(): ShareEnv {
  if (typeof navigator === 'undefined') return {};
  return {
    share: typeof navigator.share === 'function' ? (data) => navigator.share(data) : undefined,
    canShare: typeof navigator.canShare === 'function' ? (data) => navigator.canShare(data) : undefined,
  };
}
