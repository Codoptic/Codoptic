import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import type { CodeAgentContext } from '@/lib/code-space/runtime/tools/context';
import { reverseOpen, reverseSpec, reverseTrace } from '@/lib/code-space/runtime/tools/reverseTools';
import { copyFiles } from '@/lib/code-space/runtime/tools/copyFiles';
import type { ToolHost } from '@/lib/code-space/runtime/tools/host';
import { GET } from '@/app/api/reverse/studies/route';
import { studyRefsFromToolCalls } from '../studyRefs';
import { loadLedger } from '../ledger';
import { tempState, writeTree } from './fixtures';

let state: { dir: string; cleanup: () => void };
let work: string;

beforeEach(() => {
  state = tempState();
  work = mkdtempSync(path.join(os.tmpdir(), 'codoptic-study-'));
});

afterEach(() => {
  state.cleanup();
  rmSync(work, { recursive: true, force: true });
});

const call = (name: string, input: Record<string, unknown>): ToolCall => ({ id: name, name, input } as unknown as ToolCall);

/** A study over a small folder, with one fact cited. Returns the target id and the evidence id to cite. */
async function studied(): Promise<{ id: string; evidence: string; context: CodeAgentContext }> {
  const folder = path.join(work, 'Demo');
  writeTree(folder, { 'main.js': 'fetch("/api/real");\n' });
  const context = { root: work } as unknown as CodeAgentContext;
  const opened = await reverseOpen(call('reverse_open', { path: folder, right: 'own' }), context);
  const id = /Target id: (t_[0-9a-f]{12})/.exec(opened.content)?.[1] ?? '';
  await reverseTrace(call('reverse_trace', { target: id, term: '/api/real' }), {});
  return { id, evidence: Object.keys(loadLedger(id))[0] ?? '', context };
}

describe('an accepted spec is a study the person can see', () => {
  it('names the study in the result, and reads the study from the conversation', async () => {
    const { id, evidence, context } = await studied();
    const claims = [{ text: 'The app calls /api/real.', evidence: [evidence], quote: '/api/real' }];
    const result = await reverseSpec(call('reverse_spec', { target: id, title: 'Demo spec', claims, diagram: { nodes: [{ name: 'App' }] } }), context);
    expect(result.isError).toBeFalsy();
    const study = /Study: (t_[0-9a-f]{12})\/(\S+)/.exec(result.content);
    expect(study?.[1]).toBe(id);
    const refs = studyRefsFromToolCalls([{ name: 'reverse_spec', status: 'success', input: { title: 'Demo spec' }, output: result.content }, { name: 'reverse_spec', status: 'error', output: result.content }]);
    expect(refs).toEqual([{ target: id, spec: study?.[2], title: 'Demo spec' }]);
  });

  it('is copied into the project by the file tool, which asks as for any file; nothing else outside the project is', async () => {
    const { id, evidence, context } = await studied();
    const claims = [{ text: 'The app calls /api/real.', evidence: [evidence] }];
    const written = await reverseSpec(call('reverse_spec', { target: id, claims }), context);
    const spec = /Spec checked and written: (\S+)/.exec(written.content)?.[1] ?? '';
    expect(written.content).toContain('copyFrom');
    const host = { decide: () => ({ permission: 'allowed' }) } as unknown as ToolHost;
    const copy = (from: string) => copyFiles(host, call('create_files', {}), context, [{ path: 'docs/study.md', from }]);
    writeFileSync(path.join(state.dir, 'other.md'), 'private');
    expect((await copy(path.join(state.dir, 'other.md'))).isError).toBe(true);
    expect((await copy(`${path.dirname(spec)}/../../../other.md`)).isError).toBe(true);
    expect((await copy(spec)).isError).toBeFalsy();
    expect(readFileSync(path.join(work, 'docs', 'study.md'), 'utf8')).toContain('The app calls /api/real.');
  });
});

describe('the studies route lists a target\'s specs and reads one, and refuses any other id', () => {
  it('lists the study with its title, returns its Markdown, and refuses a path as an id', async () => {
    const { id, evidence, context } = await studied();
    const claims = [{ text: 'The app calls /api/real.', evidence: [evidence] }];
    const result = await reverseSpec(call('reverse_spec', { target: id, title: 'Demo spec', claims, diagram: { nodes: [{ name: 'App' }] } }), context);
    const study = /Study: t_[0-9a-f]{12}\/(\S+)/.exec(result.content)?.[1] ?? '';
    const list = await (await GET(new Request(`http://localhost/api/reverse/studies?target=${id}`))).json();
    expect(list.studies[0]).toMatchObject({ target: id, study, title: 'Demo spec' });
    const one = await (await GET(new Request(`http://localhost/api/reverse/studies?target=${id}&study=${study}`))).json();
    expect(one.markdown).toContain('# Demo spec');
    expect(one.diagram).toContain('App');
    const bad = await GET(new Request(`http://localhost/api/reverse/studies?target=${encodeURIComponent('../../etc')}`));
    expect(bad.status).toBe(400);
    const traversal = await GET(new Request(`http://localhost/api/reverse/studies?target=${id}&study=..%2F..%2Fsecret`));
    expect(traversal.status).toBe(400);
  });
});
