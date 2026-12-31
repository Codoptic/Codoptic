import { describe, expect, it } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers/types';
import { runDocumentRequest, type DocTurn } from '../agentLoop';
import type { PageLook } from '../tool';

/** A picture with ink out to the left edge, so the look finds a missing margin. */
async function noMarginLook(folder: string): Promise<PageLook> {
  return async () => {
    const png = new PNG({ width: 300, height: 200 });
    png.data.fill(255);
    for (let y = 20; y < 50; y++) for (let x = 0; x < 250; x++) { const i = (y * 300 + x) * 4; png.data[i] = 0; png.data[i + 1] = 0; png.data[i + 2] = 0; }
    const picture = path.join(folder, `look-${Math.random().toString(36).slice(2)}.png`);
    await writeFile(picture, PNG.sync.write(png));
    return { pictures: [picture] };
  };
}

/** A fake model: each call returns the next scripted turn and records what it was shown. */
function scripted(turns: AssistantTurn[]): { turn: DocTurn; seen: ChatMessage[][] } {
  const seen: ChatMessage[][] = [];
  let i = 0;
  const turn: DocTurn = async (messages) => {
    seen.push(messages.map((m) => ({ ...m })));
    const next = turns[i++];
    if (!next) throw new Error('the fake model had no more turns');
    return next;
  };
  return { turn, seen };
}

const call = (id: string, input: Record<string, unknown>): AssistantTurn => ({ text: '', toolCalls: [{ id, name: 'make_document', input }], stopReason: 'tool_use' });
const done = (text: string): AssistantTurn => ({ text, toolCalls: [], stopReason: 'end_turn' });

describe('a document request through a model that calls make_document', () => {
  it('makes a one-page brief, looks at it, changes the page, and returns only the finished file', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'loop-'));
    const brief = { kind: 'report', title: 'Garden brief', theme: 'plain', pages: [{ title: 'Brief', blocks: [{ type: 'text', text: 'Forty families are waiting.' }] }] };
    const fake = scripted([
      call('c1', { action: 'create', name: 'Brief', document: brief }),
      call('c2', { action: 'change', name: 'Brief.docx', page: 1, replacement: { title: 'Brief', blocks: [{ type: 'text', text: 'Forty families are waiting for a plot. The water tank is funded.' }, { type: 'bullets', items: ['Grant closes 12 March', 'Council approval pending'] }] } }),
      done('The brief is ready.'),
    ]);
    const run = await runDocumentRequest('One page brief for the garden: forty families are waiting, the grant closes 12 March.', fake.turn, folder, await noMarginLook(folder));
    expect(run.finished).toBe(true);
    expect(run.calls).toBe(2);
    expect(run.final).toBe('The brief is ready.');
    // The model was shown what the look found on the first file.
    const shown = fake.seen[1]!.filter((m) => m.role === 'tool').flatMap((m) => m.toolResults ?? []).map((r) => r.content).join(' ');
    expect(shown).toMatch(/Look 1 of 3 found: page 1: ink runs to the page edge/);
    // The chat gets the changed file alone, under its plain name (changes are made in place).
    expect(run.files).toHaveLength(1);
    expect(run.files[0]!.name).toBe('Brief.docx');
  }, 120_000);

  it('makes a four-page report, changes page 2, and returns the one changed file', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'loop-'));
    const pages = ['Why now', 'Who is waiting', 'What it costs', 'Next steps'].map((title, i) => ({ title, newPage: i > 0, blocks: [{ type: 'text', text: `Invented point ${i + 1} about the garden.` }] }));
    const fake = scripted([
      call('c1', { action: 'create', name: 'Report', document: { kind: 'report', title: 'Garden report', theme: 'plain', pages } }),
      call('c2', { action: 'change', name: 'Report.docx', page: 2, replacement: { title: 'Who is waiting', blocks: [{ type: 'text', text: 'Forty families are on the list.' }] } }),
      done('The four-page report is ready.'),
    ]);
    const run = await runDocumentRequest('Four pages on the garden: why now, who is waiting, cost, next steps.', fake.turn, folder, await noMarginLook(folder));
    expect(run.finished).toBe(true);
    expect(run.calls).toBe(2);
    expect(run.files.map((f) => f.name)).toEqual(['Report.docx']);
  }, 120_000);

  it('makes a budget workbook in one call, and returns it alone', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'loop-'));
    const sheet = { kind: 'sheet', title: 'Budget', theme: 'plain', sheets: [{ name: 'Budget', columns: [{ header: 'Item' }, { header: 'Cost', format: 'currency' }], rows: [['Raised beds', 600], ['Water tank', 2400], ['Total', { formula: 'SUM(B2:B3)' }]] }] };
    const fake = scripted([call('c1', { action: 'create', name: 'Budget', document: sheet }), done('The budget is ready.')]);
    const run = await runDocumentRequest('A budget: raised beds 600, water tank 2400, with a total.', fake.turn, folder, await noMarginLook(folder));
    expect(run.finished).toBe(true);
    expect(run.calls).toBe(1);
    expect(run.files.map((f) => f.name)).toEqual(['Budget.xlsx']);
  }, 120_000);

  it('makes a letter as a report with its letter details, and returns it alone', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'loop-'));
    const letter = { kind: 'report', form: 'letter', title: 'Garden grant', theme: 'plain', letter: { date: '4 January 2027', to: ['The Grants Team'], greeting: 'Dear Grants Team,', signOff: 'Kind regards,', signer: 'Invented Person' }, pages: [{ title: 'Grant', blocks: [{ type: 'text', text: 'Please find the garden plan attached.' }] }] };
    const fake = scripted([call('c1', { action: 'create', name: 'Letter', document: letter }), done('The letter is ready.')]);
    const run = await runDocumentRequest('A letter to the Grants Team with the garden plan attached, signed by Invented Person.', fake.turn, folder, await noMarginLook(folder));
    expect(run.finished).toBe(true);
    expect(run.files.map((f) => f.name)).toEqual(['Letter.docx']);
  }, 120_000);

  it('is not finished when the model says a file is made but no file was', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'loop-'));
    const fake = scripted([call('c1', { action: 'create', name: 'Budget', document: {} }), done('The budget is ready.')]);
    const run = await runDocumentRequest('A budget with a total.', fake.turn, folder, await noMarginLook(folder));
    expect(run.calls).toBe(1);
    expect(run.files).toEqual([]);
    expect(run.finished).toBe(false);
  });
});
