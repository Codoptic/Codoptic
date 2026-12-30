'use client';

import { useMemo, useState } from 'react';
import { ChatPanel } from '../chat/ChatPanel';
import { checkDesign, passes } from '@/lib/codesign/checks';
import { tokensFromCss, tokensFromDesignMd, tokensFromTailwind, type ImportedTokens } from '@/lib/codesign/agent/designSystem';
import type { BoardBoxes, Design, DesignOp, Finding } from '@/lib/codesign/types';
import type { BoxReport } from '@/lib/codesign/preview';

export type PanelTab = 'chat' | 'checks' | 'handoff' | 'system';
const TABS: Array<{ id: PanelTab; label: string }> = [
  { id: 'chat', label: 'Chat' },
  { id: 'checks', label: 'Checks' },
  { id: 'handoff', label: 'Hand to Code' },
  { id: 'system', label: 'Import' },
];

interface Props {
  design: Design;
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  boardId: string | null;
  elementId: string | null;
  boxes: Record<string, Record<string, BoxReport>>;
  onSelect: (boardId: string, elementId: string | null) => void;
  onApply: (ops: DesignOp[], label: string) => void;
  onClose: () => void;
}

/** The right-hand panel of the editor: the design chat, the checks, the hand-off to Code and the design-system import. */
export function SidePanel(props: Props) {
  const { design, tab, onTab, onClose } = props;
  return (
    <aside aria-label="Design panel" className="flex h-full min-h-0 w-full flex-col border-l border-ink-800 bg-ink-900 md:w-[340px]">
      <div className="flex items-center justify-between gap-2 border-b border-ink-800 px-2 py-1">
        <div role="tablist" aria-label="Panel" className="flex min-w-0 gap-1 overflow-x-auto">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              type="button"
              aria-selected={tab === t.id}
              onClick={() => onTab(t.id)}
              className={`min-h-9 rounded-md px-2 text-sm md:min-h-0 ${tab === t.id ? 'bg-ink-800 text-ink-100' : 'text-ink-400 hover:text-ink-100'}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <button type="button" onClick={onClose} aria-label="Close the panel" className="min-h-9 min-w-9 rounded-md text-ink-400 hover:text-ink-100 md:min-h-0 md:min-w-0 md:px-2">×</button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {tab === 'chat' ? <ChatTab {...props} /> : null}
        {tab === 'checks' ? <ChecksTab design={design} boxes={props.boxes} onSelect={props.onSelect} /> : null}
        {tab === 'handoff' ? <HandoffTab designId={design.id} boardIds={design.boards.map((b) => b.id)} /> : null}
        {tab === 'system' ? <ImportTab design={design} onApply={props.onApply} /> : null}
      </div>
    </aside>
  );
}

/** The chat slot. The panel reads the selection when each message is sent, so the agent sees what is open now. */
function ChatTab({ design, boardId, elementId }: Props) {
  const scope = useMemo(() => () => ({ boardId: boardId ?? undefined, selectedId: elementId ?? undefined, lastSeenRevision: design.revision }), [boardId, elementId, design.revision]);
  return (
    <div className="flex h-full min-h-[320px] flex-col px-2 pb-2">
      <ChatPanel designId={design.id} scope={scope} />
    </div>
  );
}

/** Runs the design's quality checks on the boxes the preview measured. Faults come first; a press selects the element. */
function ChecksTab({ design, boxes, onSelect }: { design: Design; boxes: Props['boxes']; onSelect: Props['onSelect'] }) {
  const [ran, setRan] = useState(false);
  const measured: BoardBoxes[] = Object.entries(boxes).map(([board, b]) => ({ board, revision: design.revision, boxes: b }));
  const findings: Finding[] = useMemo(() => (ran ? checkDesign({ design, measured }) : []), [ran, design, measured]);
  const faults = findings.filter((f) => f.level === 'fault');
  return (
    <section className="space-y-3 p-3 text-sm text-ink-100" aria-label="Checks">
      <div className="flex items-center justify-between gap-2">
        <p role="status">{!ran ? 'Not checked yet.' : passes(findings) ? 'No faults found.' : `${faults.length} ${faults.length === 1 ? 'fault' : 'faults'} to fix`}{ran && findings.length > faults.length ? `, ${findings.length - faults.length} advice` : ''}</p>
        <button type="button" onClick={() => setRan(true)} className="min-h-9 rounded-md border border-ink-700 px-3 hover:bg-ink-800 md:min-h-0 md:py-1">{ran ? 'Check again' : 'Check design'}</button>
      </div>
      <ul className="space-y-2">
        {findings.map((f, i) => (
          <li key={`${f.rule}-${f.board}-${f.element ?? ''}-${i}`} className="rounded-md border border-ink-800 p-2">
            <p className="text-ink-200">{f.text}</p>
            <div className="mt-1 flex gap-2">
              <button type="button" onClick={() => onSelect(f.board, f.element ?? null)} className="min-h-9 rounded-md px-2 text-accent hover:bg-ink-800 md:min-h-0 md:py-1">Select</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Stages a hand-off for Code. Sending it into a project folder needs a folder the person names and a second press. */
function HandoffTab({ designId, boardIds }: { designId: string; boardIds: string[] }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [staged, setStaged] = useState<{ stamp: string } | null>(null);
  const [folder, setFolder] = useState('');
  async function stage() {
    setBusy(true);
    setMessage(null);
    const res = await fetch(`/api/codesign/${designId}/handoff`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ boards: boardIds }) });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (res.ok && body.stamp) {
      setStaged({ stamp: body.stamp });
      setMessage('Staged for Code. Nothing has been sent yet.');
    } else setMessage(body.error ?? 'The hand-off could not be staged.');
  }
  async function send() {
    if (!staged || !folder.trim()) return;
    setBusy(true);
    const res = await fetch(`/api/codesign/${designId}/handoff`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ stamp: staged.stamp, projectDir: folder.trim() }) });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    setMessage(res.ok ? `Sent ${body.files ?? ''} files to ${body.target ?? 'the project folder'}.` : body.error ?? 'The hand-off could not be sent.');
  }
  return (
    <section className="space-y-3 p-3 text-sm text-ink-100" aria-label="Hand to Code">
      <p className="text-ink-400">Packs every board with its words, pictures and a brief. Nothing starts a coding run.</p>
      <button type="button" disabled={busy} onClick={stage} className="min-h-9 w-full rounded-md bg-accent px-3 text-ink-950 disabled:opacity-50 md:min-h-0 md:py-1.5">Stage hand-off</button>
      {staged ? (
        <div className="space-y-2">
          <label className="block text-ink-300" htmlFor="handoff-folder">Project folder</label>
          <input id="handoff-folder" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="/path/to/project" className="min-h-9 w-full rounded-md border border-ink-700 bg-ink-950 px-2 md:min-h-0 md:py-1" />
          <button type="button" disabled={busy || !folder.trim()} onClick={send} className="min-h-9 w-full rounded-md border border-ink-700 px-3 disabled:opacity-50 md:min-h-0 md:py-1.5">Send to this folder</button>
        </div>
      ) : null}
      {message ? <p role="status" className="text-ink-300">{message}</p> : null}
    </section>
  );
}

/** Reads colours, type and spacing from CSS, a Tailwind theme or a DESIGN.md. Shows what was found, then applies it as one step. */
function ImportTab({ design, onApply }: { design: Design; onApply: Props['onApply'] }) {
  const [kind, setKind] = useState<'css' | 'tailwind' | 'design-md'>('css');
  const [text, setText] = useState('');
  const found: ImportedTokens | null = useMemo(() => {
    if (!text.trim()) return null;
    return kind === 'css' ? tokensFromCss(text) : kind === 'tailwind' ? tokensFromTailwind(text) : tokensFromDesignMd(text);
  }, [kind, text]);
  return (
    <section className="space-y-3 p-3 text-sm text-ink-100" aria-label="Design system import">
      <label className="block text-ink-300" htmlFor="import-kind">What you are pasting</label>
      <select id="import-kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} className="min-h-9 w-full rounded-md border border-ink-700 bg-ink-950 px-2 md:min-h-0 md:py-1">
        <option value="css">CSS variables</option>
        <option value="tailwind">Tailwind theme</option>
        <option value="design-md">DESIGN.md</option>
      </select>
      <textarea
        aria-label="Paste the design system text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onDrop={(e) => {
          e.preventDefault();
          const file = e.dataTransfer.files[0];
          if (file) void file.text().then(setText);
        }}
        onDragOver={(e) => e.preventDefault()}
        rows={8}
        placeholder="Paste CSS, a Tailwind theme or a DESIGN.md here, or drop a file."
        className="w-full rounded-md border border-ink-700 bg-ink-950 p-2 font-mono text-xs"
      />
      {found ? (
        <div className="space-y-2">
          <p role="status">Found {found.tokens.length} {found.tokens.length === 1 ? 'value' : 'values'}{found.refused.length ? `, ${found.refused.length} not taken` : ''}.</p>
          <ul className="max-h-48 space-y-1 overflow-auto font-mono text-xs text-ink-300">
            {found.tokens.map((t) => (
              <li key={t.name} className="flex items-center gap-2">
                {t.kind === 'colour' ? <span aria-hidden className="inline-block h-3 w-3 rounded-sm border border-ink-700" style={{ background: t.value }} /> : null}
                <span>{t.name}</span><span className="text-ink-500">{t.value}</span>
              </li>
            ))}
          </ul>
          {found.refused.length ? <ul className="text-xs text-ink-400">{found.refused.map((r) => <li key={r.name}>{r.name}: {r.reason}</li>)}</ul> : null}
          <button
            type="button"
            disabled={found.tokens.length === 0}
            onClick={() => onApply(found.tokens.map((token) => ({ op: 'token.put', token })), `Import a design system from ${kind === 'design-md' ? 'DESIGN.md' : kind === 'css' ? 'CSS' : 'Tailwind'}`)}
            className="min-h-9 w-full rounded-md bg-accent px-3 text-ink-950 disabled:opacity-50 md:min-h-0 md:py-1.5"
          >
            Apply {found.tokens.length} to {design.title}
          </button>
        </div>
      ) : null}
    </section>
  );
}
