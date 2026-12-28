'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, ChevronRight, Download, EyeOff, File, Folder, FolderOpen, GitBranch, RefreshCw, ScanSearch, Undo2, X } from 'lucide-react';
import { Button, IconButton, Segmented, Switch } from '@/components/ui';
import { readUiPreference, writeUiPreference } from '@/lib/state/uiPreferences';
import type { RepoSourceConfig, RepoSourceType } from '@/lib/agent/repo/repoTypes';
import { scanKey } from './repoTarget';

interface ScanResult {
  resolved: string;
  fileCount: number;
  totalBytes: number;
  byExt: Record<string, number>;
  manifests: string[];
  entrypoints: string[];
  apiRoutes: string[];
  components: string[];
  schemas: string[];
  infra: string[];
  docs: string[];
  tests: number;
  depHints: string[];
  likelyStack: string[];
  clonedFrom?: string;
}

/** A proxy or a crashed server can answer with a page that is not JSON; say so in plain words. */
async function readReply<T extends object>(res: Response): Promise<Partial<T> & { error?: string }> {
  const text = await res.text();
  try {
    return JSON.parse(text) as Partial<T> & { error?: string };
  } catch {
    return { error: `Codoptic could not read the reply (${res.status}). Try again.` } as Partial<T> & { error?: string };
  }
}

interface BrowseEntry {
  name: string;
  path: string;
  type: 'dir' | 'file';
}

interface RepoInputProps {
  onScan: (path: string, result: ScanResult, ignoredFolders: string[], source: RepoSourceConfig) => void;
  onConfigChange?: (path: string, ignoredFolders: string[], source: RepoSourceConfig) => void;
  maxMode: boolean;
  onMaxModeChange: (next: boolean) => void;
  instructionMode: boolean;
  onInstructionModeChange: (next: boolean) => void;
}

// Motivation vs Logic: the browser is the user's main lever to keep noisy folders/files out of
// the agent's view, so we surface it inline (always visible) rather than hiding it behind a "..."
// modal. Each row exposes a kebab menu with Cancel/Ignore so the action is explicit and
// reversible — clicking Ignore appends to the existing `ignoredFolders` list which the analyze
// API already plumbs straight into the scanner.
export function RepoInput({ onScan, onConfigChange, maxMode, onMaxModeChange, instructionMode, onInstructionModeChange }: RepoInputProps) {
  const [sourceType, setSourceType] = useState<RepoSourceType>('local');
  const [path, setPath] = useState('');
  const [localPath, setLocalPath] = useState('');
  const [repoUrl, setRepoUrl] = useState('');
  const [pat, setPat] = useState('');
  const [hasLocalCheckout, setHasLocalCheckout] = useState(true);
  const [ignoredFolders, setIgnoredFolders] = useState<string[]>([]);
  const [browserParent, setBrowserParent] = useState('');
  const [entries, setEntries] = useState<BrowseEntry[]>([]);
  const [loadingEntries, setLoadingEntries] = useState(false);
  const [browseError, setBrowseError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [previewStatus, setPreviewStatus] = useState<{
    kind: 'loading' | 'success' | 'error';
    message: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ScanResult | null>(null);
  // Whether the folder above could be listed; an unreadable path is not the same as an empty folder.
  const [listed, setListed] = useState(false);
  const hydratedRef = useRef(false);

  const browserRef = useRef<HTMLDivElement | null>(null);
  const browseRef = useRef<AbortController | null>(null);
  const scanRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    browseRef.current?.abort();
    scanRef.current?.abort();
  }, []);

  const composeSourceConfig = useCallback(
    (overrides: Partial<RepoSourceConfig> = {}): RepoSourceConfig => ({
      // Root Cause vs Logic: local-path mode and GitHub mode share one config object, so blank
      // optional GitHub fields can leak into requests unless we normalize them at the edge.
      sourceType: overrides.sourceType ?? sourceType,
      repoPath: overrides.repoPath ?? path,
      repoUrl:
        (overrides.sourceType ?? sourceType) === 'github'
          ? (overrides.repoUrl ?? repoUrl).trim() || undefined
          : undefined,
      authMode:
        overrides.authMode ??
        ((overrides.sourceType ?? sourceType) === 'github' && (overrides.pat ?? pat.trim()) ? 'pat' : 'none'),
      pat: (overrides.sourceType ?? sourceType) === 'github' ? (overrides.pat ?? pat).trim() || undefined : undefined,
    }),
    [path, pat, repoUrl, sourceType],
  );

  const emitConfigChange = useCallback(
    (nextPath = path, nextIgnored = ignoredFolders, overrides: Partial<RepoSourceConfig> = {}) => {
      onConfigChange?.(nextPath, nextIgnored, composeSourceConfig(overrides));
    },
    [composeSourceConfig, ignoredFolders, onConfigChange, path],
  );

  // Root Cause vs Logic: this bootstrap effect was keyed off `emitConfigChange`, which changes
  // whenever `path` changes. A successful preview updates `path`, so the effect replayed the
  // saved-config hydration and emitted a fresh config change that cleared the parent scan state.
  // We run it once on mount so preview success can keep the repo marked ready.
  useEffect(() => {
    if (hydratedRef.current) return;
    hydratedRef.current = true;

    const savedSourceType = readUiPreference('repoSourceType') ?? 'local';
    const savedPath = readUiPreference('repoPath') ?? '';
    const savedLocalPath = readUiPreference('repoLocalPath') ?? '';
    const savedRepoUrl = readUiPreference('repoUrl') ?? '';
    const savedIgnored = readUiPreference('repoIgnoredFolders') ?? [];
    const initialLocalPath = savedSourceType === 'local' ? savedPath || savedLocalPath : savedLocalPath;
    const initialActivePath = savedSourceType === 'local' ? savedPath || savedLocalPath : savedPath;
    setSourceType(savedSourceType);
    setRepoUrl(savedRepoUrl);
    setLocalPath(initialLocalPath);
    setHasLocalCheckout(savedSourceType === 'local' || Boolean(initialActivePath));
    if (savedIgnored.length) {
      setIgnoredFolders(savedIgnored);
    }

    if (initialActivePath) {
      setPath(initialActivePath);
      onConfigChange?.(
        initialActivePath,
        savedIgnored,
        composeSourceConfig({
          sourceType: savedSourceType,
          repoPath: initialActivePath,
          repoUrl: savedRepoUrl,
          authMode: 'none',
        }),
      );
    } else if (savedSourceType === 'local') {
      fetch('/api/repo/scan')
        .then((r) => r.json())
        .then((d: { defaultPath?: string }) => {
          if (d.defaultPath) {
            setPath(d.defaultPath);
            setLocalPath(d.defaultPath);
            writeUiPreference('repoLocalPath', d.defaultPath);
            onConfigChange?.(
              d.defaultPath,
              savedIgnored,
              composeSourceConfig({
                sourceType: savedSourceType,
                repoPath: d.defaultPath,
                repoUrl: savedRepoUrl,
                authMode: 'none',
              }),
            );
          }
        })
        .catch(() => setPreviewStatus({ kind: 'error', message: 'Codoptic could not suggest a folder. Type the path.' }));
    } else {
      setPath('');
    }
  }, [onConfigChange]);

  const loadEntries = useCallback(
    async (parent = '', quiet = false) => {
      if (!path || !hasLocalCheckout) return;
      // Only the newest listing may change the screen; an older answer that arrives late is dropped.
      browseRef.current?.abort();
      const ac = new AbortController();
      browseRef.current = ac;
      // A server that never answers must not leave the list on "Loading…".
      const timer = window.setTimeout(() => ac.abort(new DOMException('Timed out', 'TimeoutError')), 10_000);
      setLoadingEntries(true);
      setBrowseError(null);
      try {
        const res = await fetch('/api/repo/directories', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rootPath: path, parent }),
          signal: ac.signal,
        });
        const data = await readReply<{ parent: string; entries: BrowseEntry[]; directories: { name: string; path: string }[] }>(res);
        if (!res.ok || data.error) throw new Error(data.error ?? 'Codoptic could not list this folder. Check the path.');
        setBrowserParent(data.parent ?? '');
        const next: BrowseEntry[] = Array.isArray(data.entries)
          ? data.entries
          : Array.isArray(data.directories)
            ? data.directories.map((d) => ({ ...d, type: 'dir' as const }))
            : [];
        setEntries(next);
        setListed(true);
      } catch (err) {
        if (browseRef.current !== ac) return;
        // While the path is still being typed, a partial path is not an error worth showing in red.
        const timedOut = ac.signal.reason instanceof DOMException && ac.signal.reason.name === 'TimeoutError';
        if (!quiet) setBrowseError(timedOut ? 'Codoptic did not answer. Try again.' : err instanceof Error ? err.message : String(err));
        setEntries([]);
        setListed(false);
      } finally {
        window.clearTimeout(timer);
        if (browseRef.current === ac) setLoadingEntries(false);
      }
    },
    [hasLocalCheckout, path],
  );

  // Auto-load the root listing once typing pauses, so the picker is never empty and a half-typed path is not sent on every key.
  useEffect(() => {
    if (!path || !hasLocalCheckout) {
      setEntries([]);
      setBrowserParent('');
      setListed(false);
      return;
    }
    const timer = window.setTimeout(() => void loadEntries('', true), 300);
    return () => window.clearTimeout(timer);
  }, [hasLocalCheckout, loadEntries, path]);

  const onPathChange = (value: string) => {
    writeUiPreference('repoPath', value);
    if (sourceType === 'local') {
      setLocalPath(value);
      writeUiPreference('repoLocalPath', value);
    }
    setPath(value);
    if (sourceType === 'local') {
      setHasLocalCheckout(Boolean(value.trim()));
    }
    setResult(null);
    setPreviewStatus(null);
    emitConfigChange(value, ignoredFolders, {
      sourceType,
      repoPath: value,
      repoUrl,
    });
  };

  const onSourceTypeChange = (value: RepoSourceType) => {
    // Root Cause vs Logic: the same `path` state was backing both local checkout browsing and
    // GitHub clone mode, so switching sources leaked the previous local path into GitHub mode.
    // We now remember the local path separately, blank the active field in GitHub mode, and
    // restore the local path when the user switches back.
    setSourceType(value);
    writeUiPreference('repoSourceType', value);
    setResult(null);
    setPreviewStatus(null);
    if (value === 'local') {
      const restored = localPath.trim();
      setPath(restored);
      setHasLocalCheckout(Boolean(restored));
      if (restored) {
        writeUiPreference('repoPath', restored);
      }
    } else {
      if (path.trim()) {
        setLocalPath(path);
        writeUiPreference('repoLocalPath', path);
      }
      setPath('');
      writeUiPreference('repoPath', '');
      setHasLocalCheckout(false);
      setEntries([]);
      setBrowserParent('');
    }
    emitConfigChange(value === 'local' ? localPath : '', ignoredFolders, {
      sourceType: value,
      repoPath: value === 'local' ? localPath : '',
      repoUrl,
    });
  };

  const updateIgnoredFolders = (next: string[]) => {
    const cleaned = [
      ...new Set(next.map((item) => item.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')).filter(Boolean)),
    ].sort((a, b) => a.localeCompare(b));
    setIgnoredFolders(cleaned);
    writeUiPreference('repoIgnoredFolders', cleaned);
    setResult(null);
    setPreviewStatus(null);
    emitConfigChange(path, cleaned, {
      sourceType,
      repoPath: path,
      repoUrl,
    });
  };

  const parentFolder = browserParent ? browserParent.split('/').slice(0, -1).join('/') : '';

  const ignoredSet = useMemo(() => new Set(ignoredFolders), [ignoredFolders]);

  // Motivation vs Logic: once a path is on the ignore list the agent never reads it, so leaving
  // it in the browser just adds noise. We hide both direct matches and any descendants of an
  // ignored folder — the chip row at the top is the single, authoritative place to unignore.
  const isPathIgnored = useCallback(
    (relPath: string): boolean => {
      if (ignoredSet.has(relPath)) return true;
      for (const ignored of ignoredFolders) {
        if (relPath.startsWith(`${ignored}/`)) return true;
      }
      return false;
    },
    [ignoredFolders, ignoredSet],
  );

  const visibleEntries = useMemo(
    () => entries.filter((entry) => !isPathIgnored(entry.path)),
    [entries, isPathIgnored],
  );

  const hiddenCount = entries.length - visibleEntries.length;

  const onIgnoreEntry = (entry: BrowseEntry) => {
    if (ignoredSet.has(entry.path)) return;
    updateIgnoredFolders([...ignoredFolders, entry.path]);
  };

  const onOpenEntry = (entry: BrowseEntry) => {
    if (entry.type !== 'dir') return;
    void loadEntries(entry.path);
  };

  const cancelScan = () => {
    scanRef.current?.abort(new DOMException('Stopped', 'AbortError'));
  };

  const onPreview = async () => {
    const ac = new AbortController();
    scanRef.current = ac;
    // Cloning a large repository can take a while, but a scan must not hang the page forever.
    const timer = window.setTimeout(() => ac.abort(new DOMException('Timed out', 'TimeoutError')), 120_000);
    setScanning(true);
    setError(null);
    setPreviewStatus({
      kind: 'loading',
      message:
        sourceType === 'github'
          ? 'Cloning and scanning the GitHub repository...'
          : 'Scanning the selected local repository...',
    });
    try {
      // Root Cause vs Logic: GitHub mode was previously funneled through the local-path body,
      // so the scan endpoint never saw a cloneable URL. We now submit the selected source shape
      // directly and let the server resolve or clone before scanning.
      const source = composeSourceConfig({
        sourceType,
        repoPath: path,
        repoUrl,
        pat,
      });
      const res = await fetch('/api/repo/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          sourceType === 'github'
            ? { source, ignoredFolders }
            : { path, source, ignoredFolders },
        ),
        signal: ac.signal,
      });
      const data = await readReply<ScanResult>(res);
      if (!res.ok || data.error) {
        const message = data.error ?? 'Scan failed';
        setError(message);
        setResult(null);
        setPreviewStatus({ kind: 'error', message });
        return;
      }
      const scan = data as ScanResult;
      setResult(scan);
      setHasLocalCheckout(true);
      // Root Cause vs Logic: prefix-search paths like `Backend~` were being normalized to the
      // stem path after preview, which erased the sibling-scope hint the analyzer needs later.
      // We keep the user-entered alias for local prefix searches, while still surfacing the
      // resolved scan result in the preview summary.
      const preserveLocalPrefix = sourceType === 'local' && path.trim().endsWith('~');
      const nextPath = preserveLocalPrefix ? path : scan.resolved;
      setPath(nextPath);
      if (sourceType === 'local') {
        setLocalPath(nextPath);
        writeUiPreference('repoLocalPath', nextPath);
      }
      writeUiPreference('repoPath', nextPath);
      const previewResult = preserveLocalPrefix ? { ...scan, resolved: nextPath } : scan;
      const nextSource = composeSourceConfig({ sourceType, repoPath: nextPath, repoUrl, pat });
      // Kept so that a visit back to this page, from Settings for example, still shows the scan.
      writeUiPreference('repoScan', {
        key: scanKey(nextPath, ignoredFolders, nextSource),
        resolved: previewResult.resolved,
        fileCount: previewResult.fileCount,
      });
      setPreviewStatus(
        sourceType === 'github'
          ? {
              kind: 'success',
              message: `GitHub repository cloned successfully${scan.clonedFrom ? ` from ${scan.clonedFrom}` : ''}.`,
            }
          : {
              kind: 'success',
              message: 'Repository preview completed successfully.',
          },
      );
      onScan(nextPath, previewResult, ignoredFolders, nextSource);
    } catch (err) {
      const message = ac.signal.aborted
        ? ac.signal.reason instanceof DOMException && ac.signal.reason.name === 'TimeoutError'
          ? 'The scan took too long. Try again.'
          : 'Stopped waiting. A copy that was already started may still finish.'
        : err instanceof Error ? err.message : String(err);
      setError(message);
      setPreviewStatus({ kind: 'error', message });
    } finally {
      window.clearTimeout(timer);
      if (scanRef.current === ac) scanRef.current = null;
      setScanning(false);
    }
  };

  const previewDisabled = scanning || (sourceType === 'github' ? !repoUrl.trim() : !path.trim());

  const crumbs = browserParent ? browserParent.split('/') : [];

  return (
    <div className="space-y-5 text-sm">
      <Segmented
        label="Where the repository is"
        value={sourceType}
        onChange={onSourceTypeChange}
        options={[
          { id: 'local', label: 'On this Mac', icon: FolderOpen },
          { id: 'github', label: 'GitHub', icon: GitBranch },
        ]}
      />

      {sourceType === 'github' ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block font-medium text-ink-100">Repository address</span>
            <input
              value={repoUrl}
              onChange={(e) => {
                const value = e.target.value;
                setRepoUrl(value);
                writeUiPreference('repoUrl', value);
                setResult(null);
                setPreviewStatus(null);
                emitConfigChange(path, ignoredFolders, { sourceType, repoPath: path, repoUrl: value });
              }}
              placeholder="https://github.com/org/repo"
              className={INPUT}
            />
          </label>
          <label className="block">
            <span className="mb-1 block font-medium text-ink-100">Access token, for a private repository</span>
            <input
              type="password"
              autoComplete="off"
              value={pat}
              onChange={(e) => {
                const value = e.target.value;
                setPat(value);
                setResult(null);
                setPreviewStatus(null);
                emitConfigChange(path, ignoredFolders, { sourceType, repoPath: path, repoUrl, pat: value.trim() || undefined });
              }}
              placeholder="Leave blank when it is public"
              className={INPUT}
            />
          </label>
        </div>
      ) : (
        <div>
          <label htmlFor="repo-path" className="mb-1 block font-medium text-ink-100">Folder</label>
          <div className="flex gap-1">
            <input id="repo-path" value={path} onChange={(e) => onPathChange(e.target.value)} aria-describedby="repo-path-hint" placeholder="/Users/you/projects/your-repo" className={INPUT} />
            <IconButton icon={RefreshCw} label="Read the folder again" busy={loadingEntries} disabled={!path} onClick={() => void loadEntries('')} />
          </div>
          <p id="repo-path-hint" className="mt-1 text-[13px] text-ink-400">
            End a name with <code>~</code> to take in folders that start the same way: <code>Back~</code> covers Backend and Backend.API.
          </p>
        </div>
      )}

      {hasLocalCheckout && (
        <div ref={browserRef}>
          <div className="flex min-h-9 items-center gap-1">
            <nav aria-label="Folder" className="flex min-w-0 flex-1 flex-wrap items-center text-[13px]">
              <button type="button" onClick={() => void loadEntries('')} disabled={loadingEntries || !crumbs.length} className="ui-target rounded px-1 py-1 text-ink-300 enabled:hover:text-ink-100 enabled:hover:underline">
                {path.split('/').filter(Boolean).at(-1) ?? 'Top folder'}
              </button>
              {crumbs.map((name, index) => (
                <span key={index} className="flex min-w-0 items-center">
                  <ChevronRight size={14} aria-hidden className="shrink-0 text-ink-500" />
                  <button type="button" onClick={() => void loadEntries(crumbs.slice(0, index + 1).join('/'))} disabled={loadingEntries || index === crumbs.length - 1} className="ui-target truncate rounded px-1 py-1 text-ink-300 enabled:hover:text-ink-100 enabled:hover:underline">
                    {name}
                  </button>
                </span>
              ))}
            </nav>
            <IconButton icon={ArrowUp} label="Up one folder" disabled={!browserParent || loadingEntries} onClick={() => void loadEntries(parentFolder)} />
          </div>
          {browseError && <p role="alert" className="py-2 text-[13px] text-danger">{browseError}</p>}
          <div className="max-h-72 overflow-y-auto rounded-lg border border-ink-700">
            {loadingEntries ? (
              <p role="status" className="p-3 text-[13px] text-ink-400">Loading…</p>
            ) : visibleEntries.length ? (
              <ul className="p-1">
                {visibleEntries.map((entry) => (
                  <li key={entry.path} className="flex items-center rounded-md hover:bg-ink-800">
                    {entry.type === 'dir' ? (
                      <button type="button" onClick={() => onOpenEntry(entry)} className="ui-row flex min-h-8 min-w-0 flex-1 items-center gap-2 px-2 text-left text-[13px] text-ink-200 hover:text-ink-100">
                        <Folder size={16} aria-hidden className="shrink-0 text-accent-warm" />
                        <span className="min-w-0 truncate">{entry.name}</span>
                      </button>
                    ) : (
                      <span className="flex min-h-8 min-w-0 flex-1 items-center gap-2 px-2 text-[13px] text-ink-400">
                        <File size={16} aria-hidden className="shrink-0" />
                        <span className="min-w-0 truncate">{entry.name}</span>
                      </span>
                    )}
                    <IconButton icon={EyeOff} label={`Leave out ${entry.name}`} tip="Leave out" size="sm" onClick={() => onIgnoreEntry(entry)} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="p-3 text-[13px] text-ink-400">{entries.length ? 'Everything here is left out.' : listed ? 'This folder is empty.' : 'Codoptic cannot list this path yet.'}</p>
            )}
          </div>
          <p className="mt-1 text-[13px] text-ink-400">
            Build output and caches are always left out{hiddenCount > 0 ? `, and ${hiddenCount} more here by your choice` : ''}.
          </p>
        </div>
      )}

      {ignoredFolders.length > 0 && (
        <div>
          <div className="flex items-center justify-between">
            <span className="font-medium text-ink-100">Left out</span>
            <IconButton icon={Undo2} label="Put all back" tip="Put all back" tone="change" onClick={() => updateIgnoredFolders([])} />
          </div>
          <ul className="mt-1 flex flex-wrap gap-2">
            {ignoredFolders.map((folder) => (
              <li key={folder}>
                <button type="button" aria-label={`Put ${folder} back`} onClick={() => updateIgnoredFolders(ignoredFolders.filter((item) => item !== folder))} className="ui-target inline-flex min-h-8 items-center gap-1.5 rounded-md border border-ink-700 bg-ink-800 px-2 text-[13px] text-ink-200 hover:border-ink-500">
                  <span className="break-all">{folder}</span>
                  <X size={14} aria-hidden className="shrink-0" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid gap-3">
        <Switch checked={maxMode} onChange={onMaxModeChange} label="Read every relevant file" hint="Slower. Without it, reading stops at a set number of files." />
        <Switch checked={instructionMode} onChange={onInstructionModeChange} label="Also write a guide" hint="A written explanation of the system beside the diagram." />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button icon={sourceType === 'github' ? Download : ScanSearch} busy={scanning} disabled={previewDisabled} onClick={() => void onPreview()}>
          {sourceType === 'github' ? 'Copy and scan it' : 'Scan it first'}
        </Button>
        {scanning && <IconButton icon={X} label="Stop waiting" tone="stop" onClick={cancelScan} />}
        {previewDisabled && !scanning && (
          <p className="text-[13px] text-ink-400">{sourceType === 'github' ? 'Paste the repository address first.' : 'Type the folder path first.'}</p>
        )}
        {previewStatus && (
          <p role={previewStatus.kind === 'error' ? 'alert' : 'status'} className={`min-w-0 break-words text-[13px] ${previewStatus.kind === 'success' ? 'text-accent-cool' : previewStatus.kind === 'error' ? 'text-danger' : 'text-ink-400'}`}>
            {previewStatus.message}
          </p>
        )}
      </div>

      {error && previewStatus?.kind !== 'error' && <p role="alert" className="text-[13px] text-danger">{error}</p>}

      {result && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-t border-ink-700 pt-4 text-[13px]">
          <dt className="text-ink-400">Size</dt>
          <dd>{result.fileCount.toLocaleString()} files, {Math.round(result.totalBytes / 1024).toLocaleString()} KB</dd>
          <dt className="text-ink-400">Built with</dt>
          <dd className="break-words">{result.likelyStack.join(', ') || 'Not recognised'}</dd>
          <dt className="text-ink-400">Starts at</dt>
          <dd className="break-words">{result.entrypoints.slice(0, 4).join(', ') || 'Not found'}</dd>
          <dt className="text-ink-400">Found</dt>
          <dd>{result.apiRoutes.length} API routes, {result.components.length} components, {result.schemas.length} schemas</dd>
        </dl>
      )}
    </div>
  );
}

const INPUT = 'h-9 w-full min-w-0 rounded-md border border-ink-700 bg-ink-950 px-3 font-mono text-[13px] text-ink-100 placeholder:text-ink-500';
