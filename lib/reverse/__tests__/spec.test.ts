import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import type { CodeAgentContext } from '@/lib/code-space/runtime/tools/context';
import { reverseCompare, reverseInspect, reverseOpen, reverseSpec, reverseTrace } from '@/lib/code-space/runtime/tools/reverseTools';
import { compareScans } from '../compare';
import { appendEvidence, evidenceId, loadLedger } from '../ledger';
import { extractTarget } from '../extract';
import { checkSpec, renderSpec, writeSpec } from '../spec';
import { loadTarget, openTarget } from '../target';
import { makeAsar, makeZip, recordFor, tempState, writeTree } from './fixtures';

let state: { dir: string; cleanup: () => void };
let work: string;

beforeEach(() => {
  state = tempState();
  work = mkdtempSync(path.join(os.tmpdir(), 'codoptic-spec-'));
});

afterEach(() => state.cleanup());

const call = (name: string, input: Record<string, unknown>): ToolCall => ({ id: `${name}-1`, name, input } as unknown as ToolCall);
const ctx = (): CodeAgentContext => ({ root: work }) as unknown as CodeAgentContext;

/** A target with one route and one dependency, recorded in the ledger. Returns its id and one evidence id. */
async function recordedTarget(name: string, files: Record<string, string>): Promise<{ id: string; route: string }> {
  const folder = path.join(work, name);
  writeTree(folder, files);
  const opened = await openTarget({ absPath: folder, right: 'own' });
  if (!opened.ok) throw new Error(opened.message);
  const scan = extractTarget(opened.record);
  appendEvidence(opened.record.id, scan.facts);
  const route = scan.facts.find((f) => f.kind === 'endpoint' || f.kind === 'route');
  if (!route) throw new Error('no route in fixture');
  return { id: opened.record.id, route: evidenceId(opened.record.id, route) };
}

describe('the evidence gate', () => {
  it('rejects a claim with no evidence, a missing id, and a quote not in its evidence', async () => {
    const { id, route } = await recordedTarget('gate', { 'app.js': 'fetch("/api/orders");' });
    const ledger = loadLedger(id);
    const check = checkSpec(
      {
        claims: [
          { text: 'No evidence here', evidence: [] },
          { text: 'Invented id', evidence: ['ev_doesnotexist'] },
          { text: 'False quote', evidence: [route], quote: '/api/refunds' },
        ],
      },
      ledger,
    );
    expect(check.problems.join('\n')).toMatch(/claim 1 .* cites no evidence/);
    expect(check.problems.join('\n')).toMatch(/claim 2 cites ids that do not exist/);
    expect(check.problems.join('\n')).toMatch(/claim 3 quotes "\/api\/refunds", which is not in the evidence/);
  });

  it('accepts a claim whose quote is in the cited evidence, and keeps unknowns out of the evidence check', async () => {
    const { id, route } = await recordedTarget('ok', { 'app.js': 'fetch("/api/orders");' });
    const check = checkSpec(
      { claims: [{ text: 'The app calls the orders endpoint.', evidence: [route], quote: '/api/orders' }], unknowns: ['Server side is not in the target.'] },
      loadLedger(id),
    );
    expect(check.problems).toEqual([]);
    expect(check.citedIds).toEqual([route]);
  });

  it('rejects a diagram link to a node that is not declared, and accepts a valid diagram', async () => {
    const { id, route } = await recordedTarget('diag', { 'app.js': 'fetch("/api/orders");' });
    const ledger = loadLedger(id);
    const bad = checkSpec({ claims: [{ text: 'x', evidence: [route] }], diagram: { nodes: [{ name: 'Web' }], links: [{ from: 'Web', to: 'API' }] } }, ledger);
    expect(bad.problems.join('\n')).toMatch(/names a node that is not in the diagram/);
    const good = checkSpec(
      { claims: [{ text: 'x', evidence: [route] }], diagram: { nodes: [{ name: 'Web app', evidence: [route] }, { name: 'Orders API' }], links: [{ from: 'Web app', to: 'Orders API', label: 'GET orders' }] } },
      ledger,
    );
    expect(good.problems).toEqual([]);
    expect(good.diagramDsl).toContain('n_Web_app > n_Orders_API : GET orders');
  });

  it('renders unknowns apart from facts and writes the spec under the state folder', async () => {
    const { id, route } = await recordedTarget('render', { 'app.js': 'fetch("/api/orders");' });
    const ledger = loadLedger(id);
    const record = recordFor(path.join(work, 'render'), 'folder', { id });
    const input = { title: 'Orders', claims: [{ text: 'Calls orders.', evidence: [route] }], unknowns: ['Backend not visible.'] };
    const markdown = renderSpec(input, record, ledger);
    expect(markdown).toMatch(/## Facts[\s\S]*## Unknowns[\s\S]*- Backend not visible\.[\s\S]*## Evidence/);
    const written = writeSpec(record, markdown);
    expect(existsSync(written.spec)).toBe(true);
    expect(written.spec.startsWith(state.dir)).toBe(true);
    expect(readFileSync(written.spec, 'utf8')).toContain(route);
  });
});

describe('comparison', () => {
  it('reports exactly one added route and one changed dependency between two versions', async () => {
    const v1 = path.join(work, 'v1');
    const v2 = path.join(work, 'v2');
    writeTree(v1, { 'app.js': 'fetch("/api/a");', 'package.json': JSON.stringify({ name: 'shop', version: '1.0.0', dependencies: { react: '^18.0.0' } }) });
    writeTree(v2, { 'app.js': 'fetch("/api/a"); fetch("/api/b");', 'package.json': JSON.stringify({ name: 'shop', version: '2.0.0', dependencies: { react: '^19.0.0' } }) });
    const a = recordFor(v1, 'package', { id: 't_aaaaaaaaaaaa' });
    const b = recordFor(v2, 'package', { id: 't_bbbbbbbbbbbb' });
    const diff = compareScans(extractTarget(a), extractTarget(b));
    expect(diff.added.filter((i) => i.kind === 'endpoint').map((i) => i.key)).toEqual(['/api/b']);
    expect(diff.removed.filter((i) => i.kind === 'endpoint')).toHaveLength(0);
    expect(diff.changed.map((i) => `${i.kind}:${i.key}:${i.from?.value}->${i.to?.value}`)).toContain('dependency:react:^18.0.0->^19.0.0');
  });
});

describe('tools', () => {
  it('refuses a target that was never opened, and says what to ask', async () => {
    const result = await reverseInspect(call('reverse_inspect', { target: 't_000000000000' }));
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/Open it first with reverse_open/);
  });

  it('refuses reverse_open without a right, and opens with the right', async () => {
    const folder = path.join(work, 'tool-open');
    writeTree(folder, { 'index.js': 'fetch("/api/x")' });
    const refused = await reverseOpen(call('reverse_open', { path: folder }), ctx());
    expect(refused.isError).toBe(true);
    const opened = await reverseOpen(call('reverse_open', { path: folder, right: 'own' }), ctx());
    expect(opened.isError).toBeFalsy();
    expect(opened.content).toMatch(/Target id: t_[0-9a-f]{12}/);
    expect(opened.content).toMatch(/Right: the person says/);
  });

  it('rejects a spec that cites an id the target never returned, and writes one that cites real ids', async () => {
    const folder = path.join(work, 'tool-spec');
    writeTree(folder, { 'app.js': 'fetch("/api/orders");' });
    const opened = await reverseOpen(call('reverse_open', { path: folder, right: 'own' }), ctx());
    const id = /Target id: (t_[0-9a-f]{12})/.exec(opened.content)?.[1] ?? '';
    const bad = await reverseSpec(call('reverse_spec', { target: id, claims: [{ text: 'Made up', evidence: ['ev_fake'] }] }));
    expect(bad.isError).toBe(true);
    expect(bad.content).toMatch(/do not exist/);

    const inspected = await reverseInspect(call('reverse_inspect', { target: id, what: 'endpoints' }));
    const evidence = /(ev_[0-9a-f]{12}) endpoint/.exec(inspected.content)?.[1];
    expect(evidence).toBeTruthy();
    const good = await reverseSpec(call('reverse_spec', { target: id, title: 'Shop', claims: [{ text: 'Calls orders.', evidence: [evidence], quote: '/api/orders' }], unknowns: ['Server code not visible.'] }));
    expect(good.isError).toBeFalsy();
    const specPath = /Spec checked and written: (.+)/.exec(good.content)?.[1]?.trim() ?? '';
    expect(readFileSync(specPath, 'utf8')).toContain('Server code not visible.');
  });

  it('traces a term with its context, and compares two opened targets through the tools', async () => {
    const v1 = path.join(work, 'c1');
    const v2 = path.join(work, 'c2');
    writeTree(v1, { 'main.js': 'const ok = 1;\nfetch("/api/cart");\nconst end = 2;' });
    writeTree(v2, { 'main.js': 'const ok = 1;\nfetch("/api/cart");\nfetch("/api/checkout");' });
    const a = /Target id: (t_[0-9a-f]{12})/.exec((await reverseOpen(call('reverse_open', { path: v1, right: 'own' }), ctx())).content)?.[1] ?? '';
    const b = /Target id: (t_[0-9a-f]{12})/.exec((await reverseOpen(call('reverse_open', { path: v2, right: 'own' }), ctx())).content)?.[1] ?? '';
    const trace = await reverseTrace(call('reverse_trace', { target: a, term: '/api/cart' }));
    expect(trace.content).toMatch(/main\.js:2/);
    expect(trace.content).toMatch(/1 hit\(s\) in 1 file\(s\)/);
    const compared = await reverseCompare(call('reverse_compare', { a, b }));
    expect(compared.content).toMatch(/Added in the second \(1\):\n- endpoint "\/api\/checkout"/);
  });

  it('leaves the original target untouched', async () => {
    const file = path.join(work, 'keep.asar');
    writeFileSync(file, makeAsar({ 'main.js': 'fetch("/api/keep")' }));
    const before = readFileSync(file);
    const opened = await reverseOpen(call('reverse_open', { path: file, right: 'own' }), ctx());
    const id = /Target id: (t_[0-9a-f]{12})/.exec(opened.content)?.[1] ?? '';
    await reverseInspect(call('reverse_inspect', { target: id, what: 'overview' }));
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(loadTarget(id)?.kind).toBe('asar');
  });

  it('writes state only under the state folder', async () => {
    const zip = path.join(work, 'z.zip');
    writeFileSync(zip, makeZip([{ name: 'app.js', data: 'fetch("/api/z")' }]));
    await reverseOpen(call('reverse_open', { path: zip, right: 'own' }), ctx());
    expect(existsSync(path.join(state.dir, 'reverse', 'targets'))).toBe(true);
    expect(path.resolve(state.dir)).not.toBe(path.resolve(os.homedir()));
  });
});

describe('ledger ids', () => {
  it('gives the same id for the same fact and a different one for another target', () => {
    const fact = { kind: 'route', where: 'a.js:1', quote: '/x' };
    expect(evidenceId('t_aaaaaaaaaaaa', fact)).toBe(evidenceId('t_aaaaaaaaaaaa', fact));
    expect(evidenceId('t_aaaaaaaaaaaa', fact)).not.toBe(evidenceId('t_bbbbbbbbbbbb', fact));
  });
});
