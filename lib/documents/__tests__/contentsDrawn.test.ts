import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import unzipper from 'unzipper';
import { createDocument } from '../index';
import type { DocumentModel, Page } from '../model';
import { findSoffice } from '../render';

/** Invented report: a summary and three sections. A page shares the page before it unless it asks for a new one. */
function report(newPages: boolean): DocumentModel {
  const section = (heading: string): Page => ({ title: heading, newPage: newPages, blocks: [{ type: 'text', text: `Invented words for ${heading}.` }] });
  return { kind: 'report', title: 'Invented report', theme: 'plain', pages: [
    { title: 'Summary', blocks: [{ type: 'text', text: 'Invented summary.' }] },
    section('First matter'),
    section('Second matter'),
    section('Third matter'),
  ] };
}

async function documentXml(file: string): Promise<string> {
  const zip = await unzipper.Open.buffer(await readFile(file));
  return (await zip.files.find((f) => f.path === 'word/document.xml')!.buffer()).toString('utf8');
}

describe('a report gets a contents list when it draws to four pages, not when its model has four pages', () => {
  it('leaves the contents out when four short sections draw on one page', async () => {
    if (!(await findSoffice())) return;
    const dir = await mkdtemp(path.join(os.tmpdir(), 'contents-short-'));
    const r = await createDocument(report(false), dir, 'short');
    expect(r.ok).toBe(true);
    expect(await documentXml(r.path!)).not.toContain('>Contents<');
  }, 180_000);

  it('gives the contents list when the drawn report runs to four pages', async () => {
    if (!(await findSoffice())) return;
    const dir = await mkdtemp(path.join(os.tmpdir(), 'contents-long-'));
    const r = await createDocument(report(true), dir, 'long');
    expect(r.ok).toBe(true);
    expect(await documentXml(r.path!)).toContain('>Contents<');
  }, 180_000);
});
