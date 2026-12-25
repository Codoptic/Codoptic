'use client';

import { useEffect, useState } from 'react';
import { X } from 'lucide-react';

/**
 * "Import from other agents": lists the skills, agents, commands and MCP servers already set up for Claude Code, Codex or
 * Cursor, and copies only the ones the person ticks. The list comes from a read-only scan on the server. Values such as
 * keys and passwords are never sent here; for MCP servers the dialog shows only the names the person must fill in.
 */

type Kind = 'skill' | 'agent' | 'command' | 'mcp';

interface Candidate {
  id: string;
  kind: Kind;
  name: string;
  sourceTool: 'claude' | 'codex' | 'cursor';
  scope: 'project' | 'user';
  sourcePath: string;
  description: string;
  exists: boolean;
  problem?: string;
  notes: string[];
  mcp?: { transport: 'stdio' | 'http'; target: string; args: string[]; setNames: string[] };
}

interface Outcome {
  id: string;
  name: string;
  kind?: Kind;
  status: 'imported' | 'replaced' | 'skipped';
  reason?: string;
  backup?: string;
  notes: string[];
}

const KIND_TITLE: Record<Kind, string> = { skill: 'Skills', agent: 'Agents', command: 'Slash commands', mcp: 'MCP servers' };
const TOOL_NAME: Record<Candidate['sourceTool'], string> = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor' };
const KIND_ORDER: Kind[] = ['skill', 'agent', 'command', 'mcp'];

function useEscapeKey(onClose: () => void) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
}

const CHECKBOX = 'mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-ink-600 bg-ink-900 accent-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-40';
const BUTTON = 'rounded-md px-3 py-1.5 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50';

export function ImportAgentSetupDialog({ rootPath, onClose }: { rootPath: string; onClose: () => void }) {
  useEscapeKey(onClose);
  const [includeHome, setIncludeHome] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [findings, setFindings] = useState<string[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [replace, setReplace] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  const [outcomes, setOutcomes] = useState<Outcome[] | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    setOutcomes(null);
    fetch('/api/code-space/agent-setup/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rootPath, includeHome }),
    })
      .then(async (response) => {
        const body = (await response.json().catch(() => ({}))) as { candidates?: Candidate[]; findings?: string[]; error?: string };
        if (!active) return;
        if (!response.ok || !body.candidates) {
          setLoadError(body.error ?? 'Could not look for the setup of other agents.');
          return;
        }
        setCandidates(body.candidates);
        setFindings(body.findings ?? []);
        setSelected(new Set());
        setReplace(new Set());
      })
      .catch(() => {
        if (active) setLoadError('Could not look for the setup of other agents.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [rootPath, includeHome]);

  const toggle = (set: Set<string>, id: string, on: boolean): Set<string> => {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  };

  const runImport = async () => {
    setImporting(true);
    setImportError(null);
    try {
      const response = await fetch('/api/code-space/agent-setup/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rootPath,
          includeHome,
          items: [...selected].map((id) => ({ id, replace: replace.has(id) })),
        }),
      });
      const body = (await response.json().catch(() => ({}))) as { outcomes?: Outcome[]; error?: string };
      if (!response.ok || !body.outcomes) {
        setImportError(body.error ?? 'The import did not finish. Nothing more was changed.');
        return;
      }
      setOutcomes(body.outcomes);
      setSelected(new Set());
      setReplace(new Set());
    } catch {
      setImportError('The import did not finish. Check the list and try again.');
    } finally {
      setImporting(false);
    }
  };

  const groups = KIND_ORDER.map((kind) => ({ kind, items: candidates.filter((c) => c.kind === kind) })).filter((g) => g.items.length > 0);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-agent-setup-title"
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4 sm:items-center"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="my-auto flex max-h-[calc(100dvh-2rem)] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-ink-700 bg-ink-900 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="p-5 pb-0">
            <h2 id="import-agent-setup-title" className="text-lg font-semibold">
              Import from other agents
            </h2>
            <p className="mt-1 text-sm text-ink-400">
              Bring skills, agents, commands and MCP servers you already set up for Claude Code, Codex or Cursor into Codoptic. Keys and passwords are never copied. Imported MCP servers stay off until you approve them.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onClose()}
            aria-label="Close"
            className="m-4 shrink-0 rounded p-1 text-ink-400 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          >
            <X size={16} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-4">
          <label className="flex items-center gap-2 text-sm text-ink-200">
            <input type="checkbox" className={CHECKBOX} checked={includeHome} onChange={(event) => setIncludeHome(event.target.checked)} />
            Also look in my home folder (~/.claude, ~/.codex, ~/.cursor)
          </label>
          {includeHome && (
            <p className="mt-1 text-xs text-ink-400">Home folder items are copied to your own Codoptic folder, so every project can use them.</p>
          )}

          {loading && <p className="mt-4 text-sm text-ink-400" role="status">Looking for setup…</p>}
          {loadError && <p className="mt-4 text-sm text-danger" role="alert">{loadError}</p>}

          {!loading && !loadError && candidates.length === 0 && (
            <p className="mt-4 text-sm text-ink-400">Nothing to import was found here.</p>
          )}

          {groups.map((group) => (
            <section key={group.kind} className="mt-5" aria-labelledby={`import-group-${group.kind}`}>
              <h3 id={`import-group-${group.kind}`} className="text-[13px] font-semibold uppercase tracking-wide text-ink-400">
                {KIND_TITLE[group.kind]}
              </h3>
              <ul className="mt-2 space-y-2">
                {group.items.map((item) => {
                  const disabled = Boolean(item.problem);
                  return (
                    <li key={item.id} className="rounded-lg border border-ink-700 bg-ink-950 p-3">
                      <div className="flex items-start gap-3">
                        <input
                          type="checkbox"
                          className={CHECKBOX}
                          aria-label={`Import ${item.name}`}
                          disabled={disabled || importing}
                          checked={selected.has(item.id)}
                          onChange={(event) => setSelected((prev) => toggle(prev, item.id, event.target.checked))}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="break-all text-sm font-semibold text-ink-100">{item.name}</span>
                            <span className="rounded bg-ink-800 px-1.5 py-0.5 text-xs text-ink-300">{TOOL_NAME[item.sourceTool]}</span>
                            {item.scope === 'user' && <span className="rounded bg-ink-800 px-1.5 py-0.5 text-xs text-ink-300">Home folder</span>}
                            {item.exists && !disabled && <span className="rounded bg-warn/15 px-1.5 py-0.5 text-xs text-warn">Codoptic already has this</span>}
                          </div>
                          <p className="mt-0.5 break-all text-xs text-ink-500">{item.sourcePath}</p>
                          {item.description && <p className="mt-1 text-sm text-ink-300">{item.description}</p>}
                          {item.mcp && (
                            <div className="mt-1 space-y-0.5 text-xs text-ink-300">
                              <p className="break-all">
                                {item.mcp.transport === 'stdio' ? 'Runs' : 'Connects to'}: {item.mcp.target}
                                {item.mcp.args.length > 0 ? ` ${item.mcp.args.join(' ')}` : ''}
                              </p>
                              {item.mcp.setNames.length > 0 && (
                                <p>After import, set these in mcp.json: {item.mcp.setNames.join(', ')}</p>
                              )}
                            </div>
                          )}
                          {item.notes.map((note) => (
                            <p key={note} className="mt-1 text-xs text-ink-400">{note}</p>
                          ))}
                          {disabled && <p className="mt-1 text-xs text-danger">Cannot import: {item.problem}</p>}
                          {item.exists && !disabled && (
                            <label className="mt-2 flex items-start gap-2 text-xs text-ink-300">
                              <input
                                type="checkbox"
                                className={CHECKBOX}
                                disabled={importing || !selected.has(item.id)}
                                checked={replace.has(item.id)}
                                onChange={(event) => setReplace((prev) => toggle(prev, item.id, event.target.checked))}
                              />
                              Replace the Codoptic copy. The old one is kept as a backup.
                            </label>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}

          {findings.length > 0 && (
            <section className="mt-5" aria-labelledby="import-findings">
              <h3 id="import-findings" className="text-[13px] font-semibold uppercase tracking-wide text-ink-400">Not imported or not read</h3>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-ink-400">
                {findings.map((finding) => (
                  <li key={finding} className="break-all">{finding}</li>
                ))}
              </ul>
            </section>
          )}

          {outcomes && (
            <section className="mt-5" aria-labelledby="import-result" role="status">
              <h3 id="import-result" className="text-[13px] font-semibold uppercase tracking-wide text-ink-400">Result</h3>
              <ul className="mt-2 space-y-2">
                {outcomes.map((outcome) => (
                  <li key={outcome.id} className="rounded-lg border border-ink-700 bg-ink-950 p-3 text-sm">
                    <span className="font-semibold text-ink-100">{outcome.name || 'Item'}</span>{' '}
                    <span className={outcome.status === 'skipped' ? 'text-warn' : 'text-ink-100'}>
                      {outcome.status === 'imported' ? 'Imported' : outcome.status === 'replaced' ? 'Replaced' : 'Not imported'}
                    </span>
                    {outcome.reason && <p className="mt-1 text-xs text-ink-300">{outcome.reason}</p>}
                    {outcome.backup && <p className="mt-1 break-all text-xs text-ink-400">Old copy kept at {outcome.backup}</p>}
                    {outcome.notes.map((note) => (
                      <p key={note} className="mt-1 text-xs text-ink-400">{note}</p>
                    ))}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {importError && <p className="mt-4 text-sm text-danger" role="alert">{importError}</p>}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-ink-700 px-5 py-3">
          <span className="text-xs text-ink-400">{selected.size} selected</span>
          <div className="flex gap-2">
            <button type="button" onClick={() => onClose()} className={`${BUTTON} border border-ink-700 text-ink-200 hover:bg-ink-800`}>
              {outcomes ? 'Done' : 'Cancel'}
            </button>
            {!outcomes && (
              <button
                type="button"
                onClick={() => void runImport()}
                disabled={selected.size === 0 || importing}
                className={`${BUTTON} bg-accent text-on-accent`}
              >
                {importing ? 'Importing…' : 'Import selected'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
