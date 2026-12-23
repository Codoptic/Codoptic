import { z } from 'zod';

/** Largest DSL text a project file or a version may hold. */
export const MAX_DSL_CHARS = 1_000_000;

export const PROJECT_FORMAT = 'codoptic-project-v1' as const;

export const DIAGRAM_TYPES = ['architecture', 'sequence', 'class', 'data-flow', 'deployment'] as const;
export type DiagramTypeName = (typeof DIAGRAM_TYPES)[number];

/** Position and size overrides: only the four layout numbers, each optional. */
const rectOverride = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().nonnegative(),
    height: z.number().finite().nonnegative(),
  })
  .partial();

export const overridesSchema = z.object({
  nodes: z.record(z.string().max(500), rectOverride),
  groups: z.record(z.string().max(500), rectOverride),
  edges: z.record(
    z.string(),
    z.object({
      bends: z.array(z.object({ x: z.number().finite(), y: z.number().finite() })),
    }),
  ),
});

export const viewportSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  scale: z.number().finite().positive().max(100),
});

export const projectFileSchema = z.object({
  format: z.literal(PROJECT_FORMAT),
  name: z.string().trim().min(1, 'The project needs a name.').max(120, 'The project name is longer than 120 characters.'),
  dsl: z.string().max(MAX_DSL_CHARS, 'The diagram text is longer than the 1,000,000 character limit.'),
  overrides: overridesSchema,
  viewport: viewportSchema,
  diagramType: z.enum(DIAGRAM_TYPES),
  savedAt: z.number().finite().nonnegative(),
});

export type ProjectFileData = z.infer<typeof projectFileSchema>;

export const EMPTY_OVERRIDES = { nodes: {}, groups: {}, edges: {} } as const;

/** The first problem in a schema failure, as a sentence the user can act on. */
export function describeSchemaError(error: z.ZodError): string {
  const first = error.issues[0];
  if (!first) return 'The file does not match the Codoptic project format.';
  if (first.path.length === 0) return `This is not a Codoptic project file (${first.message.toLowerCase()}).`;
  const where = `"${first.path.join('.')}"`;
  return first.message.startsWith('The ') ? first.message : `${where}: ${first.message}`;
}
