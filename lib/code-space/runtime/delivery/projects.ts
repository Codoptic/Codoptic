import { promises as fs } from 'node:fs';
import path from 'node:path';
import { projectStateBase } from '@/lib/code-space/projectStateDir';
import { DeliveryFileSchema, type DeliveryFile } from './settings';

/** Every project whose state folder holds delivery settings. A broken file is skipped, never fatal. */
export async function listDeliveryProjects(): Promise<DeliveryFile[]> {
  const folders = await fs.readdir(projectStateBase()).catch(() => [] as string[]);
  const files = await Promise.all(
    folders.map(async (folder) => {
      try {
        const parsed = DeliveryFileSchema.safeParse(JSON.parse(await fs.readFile(path.join(projectStateBase(), folder, 'delivery.json'), 'utf8')));
        return parsed.success ? parsed.data : null;
      } catch {
        return null;
      }
    }),
  );
  return files.filter((file): file is DeliveryFile => file !== null);
}
