/** What the design chat sends for one turn. In its own file so the chat's tests can hold what it sends against what the route takes. */
import { z } from 'zod';
import { SessionBody } from '@/lib/research/session';
import { BODY_LIMITS } from '@/lib/security/bodyLimit';
import { MAX_ATTACHMENTS } from './attachments';

export const TurnBody = SessionBody.extend({
  message: z.string().min(1).max(4000),
  boardId: z.string().max(64).optional(),
  selectedId: z.string().max(64).optional(),
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(4000) })).max(12).optional(),
  lastSeenRevision: z.number().int().min(0).optional(),
  /** The kind chosen when the design was started, in words (such as "Web page"). The agent run may use it. */
  kind: z.string().max(40).optional(),
  /** Reference pictures or text files the person attached. Checked again by the agent run. */
  attachments: z.array(z.object({ name: z.string().max(200), data: z.string().max(BODY_LIMITS.agentRun) })).max(MAX_ATTACHMENTS).optional(),
}).strict();
