import { randomBytes } from 'node:crypto';
import { processShared } from '@/lib/processShared';
import { safeEqual } from '@/lib/security/apiToken';

/**
 * The phone's own API routes (app/api/phone) answer only the gateway, which has checked the phone's passkey. The value is
 * made at start and kept in memory, so nothing outside this process can call them, the agent's shell included.
 */
const secret = processShared('remote.gate', () => ({ value: randomBytes(32).toString('base64url') }));

export const GATE_HEADER = 'x-codoptic-phone-gate';
export const PHONE_HEADER = 'x-codoptic-phone';
/** The waiting request this session has just confirmed with its passkey, if any. */
export const CONFIRMED_HEADER = 'x-codoptic-phone-confirmed';

export const gateValue = (): string => secret.value;

export interface PhoneCaller { phoneId: string; confirmed: string | null }

export function phoneCaller(req: Request): PhoneCaller | null {
  const presented = req.headers.get(GATE_HEADER) ?? '';
  const phoneId = req.headers.get(PHONE_HEADER);
  return phoneId && safeEqual(presented, secret.value) ? { phoneId, confirmed: req.headers.get(CONFIRMED_HEADER) } : null;
}

export const notThePhone = (): Response => Response.json({ error: { code: 'phone_only', message: 'Only a paired phone can use this address.' } }, { status: 403 });
