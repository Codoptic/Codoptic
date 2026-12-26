/** Turning lock-screen notifications on for this phone, and keeping the Mac's record of it right. */

export interface PushState { key: string; on: boolean; name: string }

const TURNED_OFF = 'codoptic:phone-notify-off';
const toBytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0));

/** `install`: an iPhone shows notifications only for a page opened from its home screen. */
export function canNotify(): 'yes' | 'install' | 'no' {
  if ('PushManager' in window && 'Notification' in window && 'serviceWorker' in navigator) return 'yes';
  return /iPhone|iPad/.test(navigator.userAgent) ? 'install' : 'no';
}

export const readPush = (): Promise<PushState | null> => fetch('/api/phone/push').then((answer) => (answer.ok ? (answer.json() as Promise<PushState>) : null), () => null);

async function tell(subscription: PushSubscriptionJSON | null): Promise<boolean> {
  const answer = await fetch('/api/phone/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ subscription: subscription && { endpoint: subscription.endpoint, keys: subscription.keys } }) });
  const value = await answer.json().catch(() => null);
  if (!answer.ok) throw new Error(value?.error?.message ?? 'Your Mac did not answer.');
  return Boolean(value?.on);
}

function worker(): Promise<ServiceWorkerRegistration> {
  // `ready` never settles when the worker could not be installed, which would leave the button busy for good.
  const late = new Promise<never>((_, fail) => setTimeout(() => fail(new Error('Notifications could not start. Close Codoptic, open it again and try once more.')), 10_000));
  return Promise.race([navigator.serviceWorker.ready, late]);
}

async function subscribe(key: string): Promise<boolean> {
  const { pushManager } = await worker();
  const wanted = toBytes(key);
  let known = await pushManager.getSubscription();
  const used = known?.options.applicationServerKey;
  // Made for another key, so this Mac could not send to it.
  if (known && used && !new Uint8Array(used).every((byte, at) => byte === wanted[at])) {
    await known.unsubscribe();
    known = null;
  }
  return tell((known ?? (await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: wanted }))).toJSON());
}

/** Call it directly from the tap: Safari ignores a permission request that comes after any waiting. */
export async function turnOn(key: string): Promise<boolean> {
  const allowed = await Notification.requestPermission();
  if (allowed !== 'granted') throw new Error(allowed === 'denied' ? 'Your phone blocks notifications for Codoptic. Allow them in its settings, then try again.' : 'Your phone did not give permission. Tap again and choose Allow.');
  localStorage.removeItem(TURNED_OFF);
  return subscribe(key);
}

export async function turnOff(): Promise<boolean> {
  localStorage.setItem(TURNED_OFF, '1');
  const on = await tell(null);
  await navigator.serviceWorker.getRegistration().then((found) => found?.pushManager.getSubscription()).then((known) => known?.unsubscribe());
  return on;
}

/** The phone allows notifications and nobody turned them off here, yet the Mac has no address for it: register again. */
export async function restore(state: PushState): Promise<boolean> {
  if (state.on || canNotify() !== 'yes' || Notification.permission !== 'granted' || localStorage.getItem(TURNED_OFF)) return state.on;
  return subscribe(state.key).catch(() => false);
}

export interface Alerts { needs: boolean; done: boolean; stuck: boolean }

/** Which kinds of news this phone is pushed. The Mac keeps the choice per phone. */
export async function readAlerts(): Promise<Alerts | null> {
  const answer = await fetch('/api/phone/push').then((reply) => (reply.ok ? reply.json() : null), () => null);
  return (answer?.alerts as Alerts | undefined) ?? null;
}

export async function saveAlerts(alerts: Alerts): Promise<Alerts> {
  const answer = await fetch('/api/phone/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ alerts }) });
  const value = await answer.json().catch(() => null);
  if (!answer.ok) throw new Error(value?.error?.message ?? 'Your Mac did not answer. Nothing was changed.');
  return value.alerts as Alerts;
}
