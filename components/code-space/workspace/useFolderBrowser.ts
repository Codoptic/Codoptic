'use client';

import { useCallback, useState } from 'react';
import { isAbortError } from '@/lib/code-space/client/fetchWithTimeout';
import type { FolderBrowserEntry, FolderBrowserResponse } from './types';
import type { WorkspaceRequest } from './useRequestScope';

// Motivation vs Logic: Browsers can't hand the Code Space backend an absolute folder path
// (the `<input webkitdirectory>` API hides `file.path` outside Electron), so we delegate
// folder picking to the existing server-side `/api/repo/directories` endpoint. It already
// walks the host filesystem with the same path guard and returns absolute paths, which lets
// us create projects automatically without the browser's "trust this site" upload prompt.
export function useFolderBrowser(params: {
  localPath: string;
  openLocalProject: (path?: string) => Promise<void>;
  request: WorkspaceRequest;
  setError: (message: string | null) => void;
}) {
  const { localPath, openLocalProject, request, setError } = params;
  const [open, setOpen] = useState(false);
  const [root, setRoot] = useState('');
  const [parent, setParent] = useState('');
  const [entries, setEntries] = useState<FolderBrowserEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [browserError, setBrowserError] = useState<string | null>(null);
  const [manualPath, setManualPath] = useState('');

  const loadEntries = useCallback(
    async (nextRootArg: string, nextParent = '') => {
      setLoading(true);
      setBrowserError(null);
      try {
        const res = await request('/api/repo/directories', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rootPath: nextRootArg || undefined, parent: nextParent }),
        });
        const data = (await res.json()) as FolderBrowserResponse;
        if (!res.ok) {
          setBrowserError(data.error ?? 'Could not list folder');
          setEntries([]);
          return;
        }
        const nextRoot = data.root ?? nextRootArg;
        const nextEntries: FolderBrowserEntry[] = Array.isArray(data.entries)
          ? data.entries
          : Array.isArray(data.directories)
            ? data.directories.map((entry) => ({ ...entry, type: 'dir' as const }))
            : [];
        setRoot(nextRoot);
        setParent(data.parent ?? nextParent ?? '');
        setEntries(nextEntries);
        setManualPath((current) => (!current || current === nextRootArg ? nextRoot : current));
      } catch (err) {
        if (isAbortError(err)) return;
        setBrowserError(err instanceof Error ? err.message : String(err));
        setEntries([]);
      } finally {
        setLoading(false);
      }
    },
    [request],
  );

  const openBrowser = useCallback(() => {
    setError(null);
    setOpen(true);
    const initialRoot = localPath.trim() || root || '';
    setManualPath(initialRoot);
    void loadEntries(initialRoot, '');
  }, [loadEntries, localPath, root, setError]);

  const closeBrowser = useCallback(() => setOpen(false), []);

  const selectFolder = useCallback(
    async (absolutePath: string) => {
      const candidate = absolutePath.trim();
      if (!candidate) return;
      setOpen(false);
      await openLocalProject(candidate);
    },
    [openLocalProject],
  );

  const handleManualOpen = useCallback(() => {
    if (!localPath.trim()) {
      openBrowser();
      return;
    }
    void openLocalProject();
  }, [localPath, openBrowser, openLocalProject]);

  return {
    open,
    root,
    parent,
    entries,
    loading,
    error: browserError,
    manualPath,
    setManualPath,
    loadEntries,
    openBrowser,
    closeBrowser,
    selectFolder,
    handleManualOpen,
  };
}
