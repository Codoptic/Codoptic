import { unnamedProvider } from '@/lib/health/unnamedProvider';
import { z } from 'zod';
import { createSchedule, deleteSchedule, parseScheduleInput, updateSchedule } from '@/lib/code-space/runtime/schedules/save';
import { listAllSchedules, ScheduleInputSchema, type ScheduleInput } from '@/lib/code-space/runtime/schedules/store';
import { phoneSchedules } from './schedules';
import { phoneProjects, projectOf } from './actions';
import type { ActResult, PhoneProject } from './types';

/**
 * The phone's schedules page: make, edit, remove, on or off, and run now. The same checks as the laptop's Schedules (save.ts)
 * apply. A phone-made schedule uses the Mac's default provider and model, and the default safety level of the laptop's form.
 */

/** Fields a phone may set. The project is fixed after it is made, and the provider and model are the Mac's defaults. */
const PhoneFields = {
  name: z.string().trim().min(1).max(120),
  prompt: z.string().trim().min(1).max(100_000),
  mode: z.enum(['ask', 'plan', 'code']),
  timing: ScheduleInputSchema.shape.timing,
  onlyWhenChanged: z.boolean(),
  enabled: z.boolean(),
};
export const PhoneScheduleInput = z.strictObject({ ...PhoneFields, project: z.string().min(1).max(200) });
/** An edit changes any of these, and each one is checked as it is when made. */
export const PhoneScheduleEdit = z.strictObject(PhoneFields).partial();

/** What an edit form needs to start from: the prompt, mode, timing and the files switch. The project is shown but not changed. */
export interface ScheduleDetails { id: string; prompt: string; mode: 'ask' | 'plan' | 'code'; timing: ScheduleInput['timing']; onlyWhenChanged: boolean }

export async function schedulesView(): Promise<{ schedules: Awaited<ReturnType<typeof phoneSchedules>>; details: ScheduleDetails[]; projects: PhoneProject[] }> {
  const records = await listAllSchedules();
  const details = records.map((record) => ({ id: record.id, prompt: record.prompt, mode: record.mode, timing: record.timing, onlyWhenChanged: record.onlyWhenChanged }));
  return { schedules: await phoneSchedules(), details, projects: (await phoneProjects()).map(({ id, name, folder }) => ({ id, name, folder })) };
}

export async function createFromPhone(input: z.infer<typeof PhoneScheduleInput>): Promise<ActResult> {
  const project = await projectOf(input.project);
  if (!project) return { ok: false, code: 'gone', said: 'That project is no longer on this Mac.' };
  const { project: _chosen, ...fields } = input;
  const full = { ...fields, projectRoot: project.root, projectName: project.name, autonomy: 'auto_safe_tools', providerId: unnamedProvider(), model: '', catchUp: false };
  const parsed = parseScheduleInput(full);
  if (!parsed.ok) return { ok: false, code: 'bad_request', said: parsed.error };
  const made = await createSchedule(parsed.value as ScheduleInput);
  return made.ok ? { ok: true, said: `Made. ${input.name} runs in ${project.name}.` } : { ok: false, code: 'not_possible', said: made.error };
}

export async function editFromPhone(id: string, patch: unknown): Promise<ActResult> {
  const parsed = PhoneScheduleEdit.safeParse(patch);
  if (!parsed.success) return { ok: false, code: 'bad_request', said: 'Check the schedule and try again.' };
  const saved = await updateSchedule(id, parsed.data);
  return saved.ok ? { ok: true, said: 'Saved.' } : { ok: false, code: saved.status === 404 ? 'gone' : 'not_possible', said: saved.error };
}

export async function removeFromPhone(id: string): Promise<ActResult> {
  const removed = await deleteSchedule(id);
  return removed.ok ? { ok: true, said: 'Deleted. Work already going carries on.' } : { ok: false, code: 'gone', said: removed.error };
}
