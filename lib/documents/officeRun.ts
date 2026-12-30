/**
 * The one way this repository runs LibreOffice on a file from a stranger. Every run goes through here, one at a time:
 * a copy of the file with its links taken out, one profile with macros, links and updates off, and the Mac sandbox that
 * the project already uses for commands, with no network and no reading of the person's home folder except its fonts.
 * Without the sandbox nothing runs: the file is not opened at all.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { seatbeltWorks } from '@/lib/code-space/runtime/sandboxRuntime';
import { readZip, writeZip } from './office/zip';

const run = promisify(execFile);
export const SOFFICE_TIME_LIMIT_MS = 120_000;

let queue: Promise<unknown> = Promise.resolve();

/** Runs one LibreOffice job after the one before it. Every caller uses this, so two runs never overlap. */
export function oneAtATime<T>(job: () => Promise<T>): Promise<T> {
  const next = queue.then(job, job);
  queue = next.catch(() => undefined);
  return next;
}

/** The registry of the one shared profile: macros off, links and updates never fetched, recalculation on load. */
export function officeProfileRegistry(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Calc/Formula/Load"><prop oor:name="OOXMLRecalcMode" oor:op="fuse"><value>0</value></prop></item>
<item oor:path="/org.openoffice.Office.Calc/Formula/Load"><prop oor:name="ODFRecalcMode" oor:op="fuse"><value>0</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Calc/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>2</value></prop></item>
<item oor:path="/org.openoffice.Office.Writer/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>2</value></prop></item>
<item oor:path="/org.openoffice.Office.Impress/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>2</value></prop></item>
</oor:items>
`;
}

const OFFICE_ZIP = /\.(docx|docm|pptx|pptm|xlsx|xlsm)$/i;
const DOCX_PART = /^word\/[^/]+\.xml$/;
const SHEET_PART = /^xl\/worksheets\/sheet\d+\.xml$/;

/**
 * A copy of an Office file with every link taken out: external relationships, external workbook links, link and
 * include fields, and formulas that reach outside the file (external references, WEBSERVICE, DDE). The stored results stay.
 */
export function withoutLinks(entries: Map<string, Buffer>, ext: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const word = /\.(docx|docm)$/i.test(ext);
  const sheet = /\.(xlsx|xlsm)$/i.test(ext);
  for (const [name, data] of entries) {
    if (sheet && name.startsWith('xl/externalLinks/')) continue;
    let text: string | undefined;
    if (name.endsWith('.rels')) text = data.toString('utf8').replace(/<Relationship\b[^>]*TargetMode\s*=\s*["']External["'][^>]*\/>/gi, '');
    else if (word && DOCX_PART.test(name)) {
      text = data.toString('utf8')
        .replace(/<w:fldSimple\b[^>]*w:instr="[^"]*\b(INCLUDE\w*|LINK|DDE\w*)\b[^"]*"[^>]*>[\s\S]*?<\/w:fldSimple>/gi, '')
        .replace(/(<w:instrText\b[^>]*>)([^<]*\b(?:INCLUDE\w*|LINK|DDE\w*)\b[^<]*)(<\/w:instrText>)/gi, '$1$3');
    } else if (sheet && name === 'xl/workbook.xml') {
      text = data.toString('utf8').replace(/<externalReferences\b[^>]*>[\s\S]*?<\/externalReferences>|<externalReferences\b[^>]*\/>/gi, '');
    } else if (sheet && SHEET_PART.test(name)) {
      text = data.toString('utf8').replace(/<f\b([^>]*)>([^<]*(?:\[\d+\]|\bWEBSERVICE\s*\(|\bDDE\w*\s*\(|\bHYPERLINK\s*\()[^<]*)<\/f>/gi, '');
    }
    out.set(name, text === undefined ? data : Buffer.from(text, 'utf8'));
  }
  return out;
}

/** The bytes of a copy of the file, with its links taken out. PDF and other files are returned as they are. */
export function linkFreeCopy(bytes: Buffer, fileName: string): Buffer {
  if (!OFFICE_ZIP.test(fileName)) return bytes;
  const opened = readZip(bytes);
  if (!opened.ok) return bytes;
  return writeZip(withoutLinks(opened.entries, path.extname(fileName)));
}

function quote(p: string): string {
  return p.replace(/[\\"]/g, '\\$&');
}

/**
 * The sandbox profile for one LibreOffice run: no network, no writes outside its own folders, and no reading of the
 * person's home folder except its fonts. Later rules win in Seatbelt, so the home denial comes before the fonts.
 */
export function sofficeSeatbelt(folders: { work: string; profile: string; app: string; home?: string }): string {
  const home = folders.home ?? os.homedir();
  const writable = [...new Set([folders.work, folders.profile, os.tmpdir(), '/private/var/folders', '/var/folders', '/private/tmp'])];
  return [
    '(version 1)',
    '(allow default)',
    // Local sockets stay open: LibreOffice talks to its own process through one. Internet and listening sockets are denied.
    '(deny network-outbound (remote ip))',
    '(deny network-bind (local ip))',
    '(deny network-inbound (local ip))',
    `(deny file-read* (subpath "${quote(home)}"))`,
    `(allow file-read* (subpath "${quote(path.join(home, 'Library', 'Fonts'))}"))`,
    `(allow file-read* (subpath "${quote(folders.app)}") (subpath "${quote(folders.work)}") (subpath "${quote(folders.profile)}"))`,
    '(deny file-write*)',
    ...writable.map((dir) => `(allow file-write* (subpath "${quote(dir)}"))`),
    '(allow file-write* (literal "/dev/null") (regex #"^/dev/fd/"))',
  ].join('\n');
}

/** Runs LibreOffice with the given convert arguments, in the sandbox and with the shared profile. Throws on failure. */
export async function runSoffice(binary: string, convertArgs: string[], work: string): Promise<void> {
  if (!seatbeltWorks()) throw new Error('the Mac sandbox is not available here, so LibreOffice was not started and the file was not opened');
  const profile = await mkdtemp(path.join(os.tmpdir(), 'lo-profile-'));
  try {
    await mkdir(path.join(profile, 'user'), { recursive: true });
    await writeFile(path.join(profile, 'user', 'registrymodifications.xcu'), officeProfileRegistry());
    const fontsConf = path.join(profile, 'fonts.conf');
    await writeFile(fontsConf, await fontConfigFor(profile));
    const app = path.resolve(binary, '..', '..', '..');
    const profile$ = await realpath(profile);
    const work$ = await realpath(work);
    const seatbelt = sofficeSeatbelt({ work: work$, profile: profile$, app: await realpath(app).catch(() => app) });
    try {
      await run(
        'sandbox-exec',
        ['-p', seatbelt, binary, '--headless', '--norestore', '--nolockcheck', '--nodefault', `-env:UserInstallation=file://${profile}`, ...convertArgs],
        // Run from the work folder: the sandbox denies the home folder, and a relative or default working folder under it stops LibreOffice.
      { cwd: work, timeout: SOFFICE_TIME_LIMIT_MS, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: profile, FONTCONFIG_FILE: fontsConf, NODE_ENV: process.env.NODE_ENV ?? 'production' } },
      );
    } catch (error) {
      const detail = error as { stderr?: string; stdout?: string; message?: string };
      const tail = `${detail.stderr ?? ''}${detail.stdout ?? ''}`.trim().split('\n').slice(-3).join(' | ');
      throw new Error(`${tail || detail.message || 'LibreOffice stopped'}`.slice(0, 300));
    }
  } finally {
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function fontConfigFor(profile: string): Promise<string> {
  const { existsSync } = await import('node:fs');
  const folders = ['/System/Library/Fonts', '/System/Library/Fonts/Supplemental', '/Library/Fonts', path.join(os.homedir(), 'Library', 'Fonts')].filter((f) => existsSync(f));
  const { fontConfigXml } = await import('./render');
  return fontConfigXml(folders, path.join(profile, 'fc-cache'));
}
