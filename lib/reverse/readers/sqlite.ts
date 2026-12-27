import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { reverseDir } from '../limits';
import { addFact, skip, type Scan } from '../scan';

/**
 * A SQLite database's schema. The bytes are copied to a temporary file and opened read-only there, so the
 * original is never touched and no row values are read. Encrypted or damaged files are named and skipped.
 */
export function readSqlite(scan: Scan, file: string, buf: Buffer): void {
  const dir = path.join(reverseDir(), 'tmp');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const copy = path.join(dir, `${randomUUID()}.sqlite`);
  writeFileSync(copy, buf, { mode: 0o600 });
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(copy, { readOnly: true });
    const objects = db.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY name LIMIT 500').all() as Array<{ type: string; name: string; sql: string | null }>;
    for (const object of objects) {
      addFact(scan, {
        kind: 'db_object',
        where: `${file}:sqlite_master(${object.name})`,
        text: `${object.type} ${object.name}${object.sql ? `: ${object.sql}` : ''}`,
        key: object.name,
        value: object.type,
        how: 'sqlite: schema from sqlite_master, read-only copy',
      });
      if (object.type !== 'table') continue;
      const columns = db.prepare(`PRAGMA table_info("${object.name.replace(/"/g, '""')}")`).all() as Array<{ name: string; type: string }>;
      for (const column of columns) {
        addFact(scan, {
          kind: 'db_column',
          where: `${file}:${object.name}`,
          text: `${object.name}.${column.name} ${column.type}`,
          key: `${object.name}.${column.name}`,
          value: column.type,
          how: 'sqlite: PRAGMA table_info',
        });
      }
    }
  } catch {
    skip(scan, file, 'the database cannot be opened (encrypted, damaged or not SQLite)');
  } finally {
    db?.close();
    rmSync(copy, { force: true });
  }
}
