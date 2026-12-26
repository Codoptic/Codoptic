import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { pushKey, pushToPhones, readSubscription, setAlerts, setSubscription } from '@/lib/remote/push';
import { ALL_ALERTS, AlertsSchema, readRemote, type PhoneAlerts } from '@/lib/remote/store';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const phone = (await readRemote()).phones.find((item) => item.id === caller.phoneId);
  return Response.json({ key: await pushKey(), on: Boolean(phone?.push), name: phone?.name ?? 'Phone', alerts: phone?.alerts ?? ALL_ALERTS satisfies PhoneAlerts });
}

export async function POST(req: Request) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const body = (read.value ?? {}) as { subscription?: unknown; alerts?: unknown };
  // Which kinds of news this phone gets. Changed on its own, so it never turns notifications on or off.
  if (body.alerts !== undefined) {
    const alerts = AlertsSchema.safeParse(body.alerts);
    if (!alerts.success) return Response.json({ error: { code: 'bad_request', message: 'Choose which news to get.' } }, { status: 400 });
    await setAlerts(caller.phoneId, alerts.data);
    return Response.json({ alerts: alerts.data });
  }
  const asked = body.subscription;
  const subscription = asked === null ? null : readSubscription(asked);
  if (asked !== null && !subscription) return Response.json({ error: { code: 'bad_request', message: 'This browser’s notifications are not supported.' } }, { status: 400 });
  await setSubscription(caller.phoneId, subscription);
  if (subscription) void pushToPhones({ title: 'Notifications are on', body: 'You will hear when a run needs you, finishes or gets stuck.', path: '/phone', tag: 'codoptic-on' });
  return Response.json({ on: subscription !== null });
}
