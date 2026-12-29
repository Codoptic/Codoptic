/**
 * `/security-audit` and `/security-audit src api`: a security audit of the whole project, or of the folders named. A folder
 * is a path inside the project, so it may not start with a slash, climb with `..`, or look like a flag.
 */
export type AuditRequest = { scope: string[] } | { error: string };

const FOLDER = /^[A-Za-z0-9._@\-]+(\/[A-Za-z0-9._@\-]+)*\/?$/;

export function parseAuditCommand(input: string): AuditRequest | null {
  const parts = input.trim().split(/\s+/);
  if (parts[0] !== '/security-audit') return null;
  const scope: string[] = [];
  for (const word of parts.slice(1)) {
    if (word.startsWith('-') || word.split('/').includes('..') || word.startsWith('/') || !FOLDER.test(word)) {
      return { error: `"${word}" is not a folder in this project. Name folders such as src or api, or leave them out for the whole project.` };
    }
    const folder = word.replace(/\/+$/, '');
    if (!scope.includes(folder)) scope.push(folder);
  }
  return { scope };
}
