import { z } from 'zod';
import { once } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { startSchedule, switchSchedule } from '@/lib/remote/schedules';
import { createFromPhone, editFromPhone, PhoneScheduleEdit, PhoneScheduleInput, removeFromPhone, schedulesView } from '@/lib/remote/settingsSchedules';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const requestId = z.string().min(8).max(64);
const id = z.string().min(1).max(200);
const Body = z.discriminatedUnion('do', [
  z.strictObject({ requestId, do: z.literal('create'), input: PhoneScheduleInput }),
  z.strictObject({ requestId, do: z.literal('edit'), id, patch: PhoneScheduleEdit }),
  z.strictObject({ requestId, do: z.literal('delete'), id }),
  z.strictObject({ requestId, do: z.literal('on'), id, on: z.boolean() }),
  z.strictObject({ requestId, do: z.literal('run'), id }),
]);

/** The schedules on this Mac as the phone sees them, and the projects a new one can go in. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  return Response.json(await schedulesView());
}

/** Makes, edits, removes, turns on or off, or runs a schedule now. Checked the same way as the laptop's Schedules page. */
export async function POST(req: Request) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, code: 'bad_request', said: 'Check the schedule and try again.' }, { status: 400 });
  const body = parsed.data;
  const result = await once(`${caller.phoneId}:${body.requestId}`, () => {
    switch (body.do) {
      case 'create': return createFromPhone(body.input);
      case 'edit': return editFromPhone(body.id, body.patch);
      case 'delete': return removeFromPhone(body.id);
      case 'on': return switchSchedule(body.id, body.on);
      case 'run': return startSchedule(body.id);
    }
  });
  return Response.json(result, { status: result.ok ? 200 : result.code === 'bad_request' ? 400 : 409 });
}
