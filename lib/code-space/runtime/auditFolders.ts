import { z } from 'zod';

/** A folder inside the project, by its path from the project root. It may not climb out, start at the root, or look like a flag. */
export const AuditFolderSchema = z
  .string()
  .min(1)
  .max(300)
  .regex(/^[A-Za-z0-9._@][A-Za-z0-9._@-]*(\/[A-Za-z0-9._@][A-Za-z0-9._@-]*)*\/?$/, { message: 'A folder is a path inside the project.' })
  .refine((value) => !value.split('/').includes('..'), { message: 'A folder may not leave the project.' });
