import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { getDocumentProxy } from 'unpdf';
import { readZip, writeZip } from '../office/zip';
import { findSoffice, renderToPdf } from '../render';
import { linkFreeCopy, officeProfileRegistry, sofficeSeatbelt } from '../officeRun';
import { docxWithBody } from './editFixtures';
import { createDocument } from '../index';
import { tempDir, zipOf } from './fixtures';

const exec = promisify(execFile);
let server: Server;
let port = 0;
let requests = 0;

beforeAll(async () => {
  server = createServer((_req, res) => {
    requests += 1;
    res.end('SERVER-WORDS-2281');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  port = (server.address() as { port: number }).port;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function pdfText(pdf: Buffer): Promise<string> {
  const doc = await getDocumentProxy(new Uint8Array(pdf));
  const parts: string[] = [];
  for (let n = 1; n <= doc.numPages; n += 1) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    parts.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' '));
  }
  return parts.join('\n');
}

const SECRET_DOCX = 'SECRET-DOCX-4417';
const SECRET_XLSX = 'SECRET-XLSX-9911';
const SECRET_PPTX = 'SECRET-PPTX-5521';

describe('LibreOffice opens a file from a stranger with no link, no network and no private words', () => {
  it('a Word file with a web and a local include field: no request leaves, and the private words stay out of the PDF', async () => {
    const soffice = await findSoffice();
    if (!soffice) return;
    const folder = await tempDir();
    const secret = path.join(folder, 'secret.txt');
    await writeFile(secret, SECRET_DOCX);
    const body = `<w:p><w:r><w:t>Invented base text.</w:t></w:r></w:p>`
      + `<w:p><w:fldSimple w:instr=" INCLUDETEXT &quot;http://127.0.0.1:${port}/x.txt&quot; "><w:r><w:t>placeholder web</w:t></w:r></w:fldSimple></w:p>`
      + `<w:p><w:fldSimple w:instr=" INCLUDETEXT &quot;file://${secret}&quot; "><w:r><w:t>placeholder local</w:t></w:r></w:fldSimple></w:p>`;
    const file = path.join(folder, 'letter.docx');
    await writeFile(file, docxWithBody(body));
    const before = requests;
    const rendered = await renderToPdf(file);
    expect(rendered.ok, rendered.ok ? '' : rendered.reason).toBe(true);
    if (!rendered.ok) return;
    const text = await pdfText(rendered.pdf);
    expect(text).toContain('Invented base text.');
    expect(text).not.toContain(SECRET_DOCX);
    expect(text).not.toContain('SERVER-WORDS');
    expect(requests - before).toBe(0);
  }, 180_000);

  it('a workbook with a WEBSERVICE formula and an external workbook link: no request, and the linked words stay out of the PDF', async () => {
    const soffice = await findSoffice();
    if (!soffice) return;
    const folder = await tempDir();
    const ExcelJS = (await import('exceljs')).default;
    const secretBook = new ExcelJS.Workbook();
    secretBook.addWorksheet('Sheet1').getCell('A1').value = SECRET_XLSX;
    const secretPath = path.join(folder, 'secret.xlsx');
    await secretBook.xlsx.writeFile(secretPath);

    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('Sheet1');
    sheet.getCell('A1').value = 'Invented note';
    sheet.getCell('B1').value = { formula: `WEBSERVICE("http://127.0.0.1:${port}/x")`, result: 0 };
    sheet.getCell('C1').value = { formula: '[1]Sheet1!A1', result: 0 };
    const plain = path.join(folder, 'plain.xlsx');
    await book.xlsx.writeFile(plain);

    // Add the external workbook link by hand, as Excel stores it: a part, its relationship, and the workbook's reference.
    const opened = readZip(await readFile(plain));
    if (!opened.ok) throw new Error(opened.reason);
    const entries = new Map(opened.entries);
    const rels = entries.get('xl/_rels/workbook.xml.rels')!.toString('utf8');
    entries.set('xl/_rels/workbook.xml.rels', Buffer.from(rels.replace('</Relationships>',
      '<Relationship Id="rIdExt1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLink" Target="externalLinks/externalLink1.xml"/></Relationships>'), 'utf8'));
    const workbook = entries.get('xl/workbook.xml')!.toString('utf8');
    entries.set('xl/workbook.xml', Buffer.from(workbook.replace('</sheets>', `</sheets><externalReferences><externalReference r:id="rIdExt1"/></externalReferences>`), 'utf8'));
    entries.set('xl/externalLinks/externalLink1.xml', Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<externalLink xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + '<externalBook r:id="rId1"><sheetNames><sheetName val="Sheet1"/></sheetNames><sheetDataSet><sheetData sheetId="0"><row r="1"><cell r="A1" t="str"><v>0</v></cell></row></sheetData></sheetDataSet></externalBook></externalLink>', 'utf8'));
    entries.set('xl/externalLinks/_rels/externalLink1.xml.rels', Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLinkPath" Target="file://${secretPath}" TargetMode="External"/></Relationships>`, 'utf8'));
    const types = entries.get('[Content_Types].xml')!.toString('utf8');
    entries.set('[Content_Types].xml', Buffer.from(types.replace('</Types>', '<Override PartName="/xl/externalLinks/externalLink1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.externalLink+xml"/></Types>'), 'utf8'));
    const linked = path.join(folder, 'linked.xlsx');
    await writeFile(linked, writeZip(entries));

    const before = requests;
    const rendered = await renderToPdf(linked);
    expect(rendered.ok, rendered.ok ? '' : rendered.reason).toBe(true);
    if (!rendered.ok) return;
    const text = await pdfText(rendered.pdf);
    expect(text).toContain('Invented');
    expect(text).not.toContain(SECRET_XLSX);
    expect(requests - before).toBe(0);
  }, 180_000);

  it('a slide with a picture linked to the web and to a local file: no request, and nothing from the local file', async () => {
    const soffice = await findSoffice();
    if (!soffice) return;
    const folder = await tempDir();
    const secret = path.join(folder, 'secret.txt');
    await writeFile(secret, SECRET_PPTX);
    const made = await createDocument({ kind: 'deck', title: 'Linked deck', theme: 'plain', pages: [{ title: 'One', blocks: [{ type: 'text', text: 'Invented words.' }] }] }, folder, 'Linked deck');
    if (!made.ok || !made.path) throw new Error(made.errors?.join('; '));
    const deck = made.path;
    const opened = readZip(await readFile(deck));
    if (!opened.ok) throw new Error(opened.reason);
    const entries = new Map(opened.entries);
    const relsName = 'ppt/slides/_rels/slide1.xml.rels';
    const rels = entries.get(relsName)!.toString('utf8');
    entries.set(relsName, Buffer.from(rels.replace('</Relationships>',
      `<Relationship Id="rIdWeb" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="http://127.0.0.1:${port}/pic.png" TargetMode="External"/>`
      + `<Relationship Id="rIdFile" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="file://${secret}" TargetMode="External"/></Relationships>`), 'utf8'));
    const pic = (id: number, rid: string) => `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Linked ${id}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="100000" y="100000"/><a:ext cx="1000000" cy="1000000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
    const slideName = 'ppt/slides/slide1.xml';
    const slide = entries.get(slideName)!.toString('utf8');
    entries.set(slideName, Buffer.from(slide.replace('</p:spTree>', `${pic(90, 'rIdWeb')}${pic(91, 'rIdFile')}</p:spTree>`), 'utf8'));
    const linked = path.join(folder, 'linked.pptx');
    await writeFile(linked, writeZip(entries));

    const before = requests;
    const rendered = await renderToPdf(linked);
    expect(rendered.ok).toBe(true);
    if (!rendered.ok) return;
    const text = await pdfText(rendered.pdf);
    expect(text).not.toContain(SECRET_PPTX);
    expect(requests - before).toBe(0);
  }, 180_000);

  it('removes every external relationship, external workbook link and link field from the copy', () => {
    const rels = zipOf({ 'word/_rels/document.xml.rels': '<Relationships><Relationship Id="a" Type="x" Target="http://a/" TargetMode="External"/><Relationship Id="b" Type="x" Target="media/1.png"/></Relationships>' });
    const opened = readZip(rels);
    if (!opened.ok) throw new Error(opened.reason);
    const copy = readZip(linkFreeCopy(rels, 'letter.docx'));
    if (!copy.ok) throw new Error(copy.reason);
    const text = copy.entries.get('word/_rels/document.xml.rels')!.toString('utf8');
    expect(text).not.toContain('External');
    expect(text).toContain('media/1.png');
  });

  it('turns macros, link updates and recalculation of links off in the one profile all runs share', () => {
    const registry = officeProfileRegistry();
    expect(registry).toContain('DisableMacrosExecution');
    expect(registry).toContain('MacroSecurityLevel');
    expect(registry).toMatch(/Calc\/Content\/Update[\s\S]*?Link[\s\S]*?<value>2<\/value>/);
  });
});

describe('the sandbox around LibreOffice', () => {
  it('cannot read the home folder and cannot reach the network', async () => {
    if (process.platform !== 'darwin') return;
    const work = await mkdtemp(path.join(os.tmpdir(), 'sandbox-probe-'));
    try {
      const profile = sofficeSeatbelt({ work, profile: work, app: '/Applications/LibreOffice.app' });
      const home = await exec('sandbox-exec', ['-p', profile, '/bin/ls', os.homedir()]).then(() => 'read', () => 'refused');
      expect(home).toBe('refused');
      const before = requests;
      const net = await exec('sandbox-exec', ['-p', profile, '/usr/bin/curl', '-s', '-m', '3', `http://127.0.0.1:${port}/`]).then(() => 'reached', () => 'refused');
      expect(net).toBe('refused');
      expect(requests - before).toBe(0);
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
  }, 60_000);
});
