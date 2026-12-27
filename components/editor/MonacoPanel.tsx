'use client';

import { useState, useMemo, useEffect, useRef } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import '@/lib/util/monacoLoader';
import type * as Monaco from 'monaco-editor';
import { AlertTriangle, Braces, Code2, WandSparkles } from 'lucide-react';
import { Segmented } from '@/components/ui';
import { useDiagramStore } from '@/lib/state/store';
import { readUiPreference, writeUiPreference, type PersistedEditorTab } from '@/lib/state/uiPreferences';
import { limitIssues } from '@/lib/dsl/check';
import { getEffectiveThresholds } from '@/lib/layout/constants';
import type { Diagnostic } from '@/lib/ir/types';
import { registerDslLanguage } from './dslLanguage';
import { FixPanel } from './FixPanel';

type Tab = PersistedEditorTab;

export function MonacoPanel() {
  const dsl = useDiagramStore((s) => s.dslText);
  const setDsl = useDiagramStore((s) => s.setDsl);
  const diagram = useDiagramStore((s) => s.diagram);
  const theme = useDiagramStore((s) => s.theme);
  const [tab, setTab] = useState<Tab>('dsl');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const monacoRef = useRef<any>(null);
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const mountedRef = useRef(false);
  const ignoreEmptyMountChange = useRef(true);

  // Root Cause vs Logic: the IR tab was eagerly stringifying the entire compiled diagram on every DSL change, even while the DSL tab was active. Large generated diagrams could spend most of the render budget serializing JSON that the user wasn't looking at yet, which made the editor feel frozen. Only materialize the IR payload when the IR tab is actually selected.
  const irText = useMemo(
    () =>
      tab === 'ir'
        ? diagram
          ? JSON.stringify(diagram, null, 2)
          : '// Render the diagram to see the IR'
        : '// Switch to JSON IR to inspect the compiled diagram',
    [diagram, tab],
  );
  // Too big to draw is a problem too, so it is marked here. The smaller limits are advice for a model writing a diagram.
  const canvasLimit = getEffectiveThresholds().renderElementLimit;
  const diagnostics = useMemo(
    () => [
      ...(diagram?.diagnostics ?? []),
      ...(diagram ? limitIssues(diagram, { maxEdges: canvasLimit, maxElements: canvasLimit }).map((issue): Diagnostic => ({ line: issue.line, column: 1, length: 1, severity: 'error', message: issue.message })) : []),
    ],
    [diagram, canvasLimit],
  );

  useEffect(() => {
    const savedTab = readUiPreference('editorTab');
    if (savedTab) setTab(savedTab);
  }, []);

  const selectTab = (nextTab: Tab) => {
    writeUiPreference('editorTab', nextTab);
    setTab(nextTab);
  };

  const onMount: OnMount = (editor, monaco) => {
    monacoRef.current = monaco;
    editorRef.current = editor as Monaco.editor.IStandaloneCodeEditor;
    mountedRef.current = true;
    registerDslLanguage(monaco);
    // Read now, not at first render: the stored theme is often restored while Monaco is still loading.
    monaco.editor.setTheme(useDiagramStore.getState().theme === 'light' ? 'codoptic-light' : 'codoptic-dark');
  };

  // When the DSL is changed externally (AI Fix, example loader, project switch) and
  // the DSL tab is active, push the new value into Monaco without resetting undo history.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || tab !== 'dsl') return;
    const model = editor.getModel();
    if (!model || model.getValue() === dsl) return;
    model.pushEditOperations(
      [],
      [{ range: model.getFullModelRange(), text: dsl, forceMoveMarkers: true }],
      () => null,
    );
  }, [dsl, tab]);

  useEffect(() => {
    const monaco = monacoRef.current;
    if (!monaco) return;
    monaco.editor.setTheme(theme === 'light' ? 'codoptic-light' : 'codoptic-dark');
  }, [theme]);

  // Apply diagnostics as markers when they change.
  useEffect(() => {
    const monaco = monacoRef.current;
    if (!monaco) return;
    const editors = monaco.editor.getEditors?.() ?? [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ed = editors.find((e: any) => e.getModel()?.getLanguageId?.() === 'codoptic');
    if (!ed) return;
    const model = ed.getModel();
    if (!model) return;
    monaco.editor.setModelMarkers(
      model,
      'codoptic',
      diagnostics.map((d) => ({
        startLineNumber: d.line,
        startColumn: d.column,
        endLineNumber: d.line,
        endColumn: d.column + (d.length ?? 1),
        message: d.message,
        severity:
          d.severity === 'error'
            ? monaco.MarkerSeverity.Error
            : d.severity === 'warning'
              ? monaco.MarkerSeverity.Warning
              : monaco.MarkerSeverity.Info,
      })),
    );
  }, [diagnostics]);

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="ui-fit shrink-0 border-b border-ink-700 bg-ink-850 p-2">
        <Segmented
          as="tabs"
          label="Code views"
          value={tab}
          onChange={selectTab}
          className="[scrollbar-width:none]"
          options={[
            { id: 'dsl', label: 'Code', icon: Code2 },
            { id: 'ir', label: 'JSON IR', icon: Braces },
            { id: 'diagnostics', label: 'Problems', icon: AlertTriangle, count: diagnostics.length },
            { id: 'fix', label: 'Fix', icon: WandSparkles },
          ]}
        />
      </div>
      <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
        {tab === 'dsl' && (
          <Editor
            height="100%"
            theme={theme === 'light' ? 'codoptic-light' : 'codoptic-dark'}
            language="codoptic"
            value={dsl}
            onChange={(v) => {
              if (!mountedRef.current) return;
              if (ignoreEmptyMountChange.current) {
                ignoreEmptyMountChange.current = false;
                if ((v === undefined || v === '') && useDiagramStore.getState().dslText) return;
              }
              setDsl(v ?? '');
            }}
            onMount={onMount}
            options={{
              minimap: { enabled: false },
              fontSize: 13,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              wordWrap: 'on',
              renderWhitespace: 'selection',
              scrollBeyondLastLine: false,
              tabSize: 2,
            }}
          />
        )}
        {tab === 'ir' && (
          <Editor
            height="100%"
            theme={theme === 'light' ? 'codoptic-light' : 'codoptic-dark'}
            language="json"
            value={irText}
            options={{
              readOnly: true,
              minimap: { enabled: false },
              fontSize: 13,
              wordWrap: 'on',
            }}
          />
        )}
        {tab === 'diagnostics' && (
          <div className="h-full overflow-y-auto bg-ink-950 p-3 text-[13px]">
            {diagnostics.length === 0 ? (
              <div className="text-ink-400">No problems. The code has no errors or warnings. Problems show here with their line numbers as you type.</div>
            ) : (
              <ul className="space-y-1.5">
                {diagnostics.map((d, i) => (
                  <li
                    key={i}
                    className={`flex items-start gap-2 rounded-md border px-2.5 py-2 ${
                      d.severity === 'error'
                        ? 'border-danger/40 bg-danger/10 text-danger'
                        : d.severity === 'warning'
                          ? 'border-warn/40 bg-warn/10 text-warn'
                          : 'border-accent/40 bg-accent/10 text-accent'
                    }`}
                  >
                    <span className="shrink-0 font-semibold capitalize">{d.severity}</span>
                    <span className="shrink-0 tabular-nums text-ink-400">Line {d.line}, column {d.column}</span>
                    <span className="min-w-0 flex-1 break-words text-ink-100">{d.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {tab === 'fix' && (
          <FixPanel onFixApplied={() => selectTab('dsl')} />
        )}
      </div>
    </div>
  );
}
