/** Input checks shared by the Costudio routes. Strict: an unknown field is refused, so a typo never changes a film silently. */
import { z } from 'zod';
import { FORMATS, MUSIC_MOODS } from './types';
import { PROJECT_ID } from './store';
import { SessionBody } from '@/lib/research/session';

export const CreateBody = z
  .object({
    idea: z.string().trim().min(1).max(2000),
    title: z.string().trim().max(60).optional(),
    purpose: z.string().trim().max(600).optional(),
    audience: z.string().trim().max(600).optional(),
    formats: z.array(z.enum(FORMATS)).min(1).max(4).optional(),
  })
  .strict();

export const ChangeBody = z
  .object({
    rev: z.number().int().min(0),
    requestId: z.string().min(1).max(100),
    ops: z.array(z.record(z.string(), z.unknown())).min(1).max(100),
  })
  .strict();

export const JobBody = z.union([
  z.object({ kind: z.literal('still'), shot: z.string().min(1).max(40), format: z.enum(FORMATS).optional() }).strict(),
  z.object({ kind: z.literal('clip'), shot: z.string().min(1).max(40), format: z.enum(FORMATS).optional(), parts: z.number().int().min(1).max(12).optional() }).strict(),
  z.object({ kind: z.literal('film'), format: z.enum(FORMATS).optional(), draft: z.boolean().optional() }).strict(),
  z.object({ stop: z.string().regex(/^[a-f0-9]{16}$/) }).strict(),
]);

/** The provider fields are the same as Codesign's agent takes (SessionBody), plus the message and the film. */
export const AgentBody = SessionBody.extend({
  message: z.string().trim().min(1).max(4000),
  projectId: z.string().regex(PROJECT_ID).optional(),
  /** The length and shapes the person chose on the start page; they reach the shape and the film, not only the words. */
  seconds: z.number().int().min(5).max(600).optional(),
  formats: z.array(z.enum(FORMATS)).min(1).max(4).optional(),
}).strict();

/** A name for a saved version, a request id for an undo or redo, a hash of one of the film's files, and a line to say. */
export const VersionBody = z.object({ name: z.string().trim().max(60).optional() }).strict();
export const StepBody = z.object({ requestId: z.string().min(1).max(100).optional() }).strict();
export const RevealBody = z.object({ hash: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
export const ListenBody = z.object({ text: z.string().trim().min(1).max(600), voice: z.string().trim().min(1).max(60).optional() }).strict();
/** The music: a mood to compose in, a seed for another version, or off. Every field is optional: no body makes another version in the same mood. */
export const MusicBody = z.object({ mood: z.enum(MUSIC_MOODS).optional(), seed: z.number().int().min(1).max(2147483647).optional(), off: z.boolean().optional(), requestId: z.string().min(1).max(100).optional() }).strict();

export const notFound = (what = 'There is no such film.') => Response.json({ error: what }, { status: 404 });
export const badRequest = (error: z.ZodError) => Response.json({ error: 'The request is not in the right form.', issues: error.issues.map((i) => i.path.join('.') + ': ' + i.message) }, { status: 400 });
