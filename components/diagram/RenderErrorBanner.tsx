'use client';

import { fixRefusal, fixTarget } from '@/lib/state/fixResult';
import { providerUsesCustomModel } from '@/lib/agent/utils/provider-models';
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { AlertTriangle, Layers, Square, Wand2, X } from 'lucide-react';
import { Button, IconButton } from '@/components/ui';
import { SLOW_REPLY_MS } from '@/components/code-space/workspace/runStatus';
import { useDiagramStore } from '@/lib/state/store';
import { compile } from '@/lib/dsl/compiler';
import { splitDiagramIntoLayers } from '@/lib/agent/planning/splitLayer';
import { readAgentStream, readErrorMessage } from '../agent/streamEvents';

interface Props {
  errors: string[];
  onDismiss: () => void;
}

// NOTE: All colours here are hardcoded Tailwind slate/red values (not ink-*).
// ink-* remaps in light theme — ink-950 becomes near-white — making the banner
// invisible. Using slate-* guarantees contrast in both dark and light themes.

// Errors that indicate ELK complexity / layout failure — NOT plain DSL syntax errors.
// The "Split Layer" button is shown only for these.
function isComplexityError(errors: string[]): boolean {
  return errors.some(
    (e) =>
      e.includes('complexity too high') ||
      e.includes('ELK layout cannot') ||
      e.includes('ELK layout failed') ||
      e.includes('Layout timed out') ||
      e.includes('Edge routing timed out') ||
      e.includes('Layout worker failed') ||
      e.includes('Fallback layout skipped') ||
      e.includes('too complex'),
  );
}

export function RenderErrorBanner({ errors, onDismiss }: Props) {
  const provider = useDiagramStore((s) => s.provider);
  const dsl = useDiagramStore((s) => s.dslText);
  const setDsl = useDiagramStore((s) => s.setDsl);
  const diagram = useDiagramStore((s) => s.diagram);
  const activeLayer = useDiagramStore((s) => s.activeLayer);
  const addSubLayers = useDiagramStore((s) => s.addSubLayers);
  const removeLayer = useDiagramStore((s) => s.removeLayer);
  const setActiveLayer = useDiagramStore((s) => s.setActiveLayer);
  const setSplitNotice = useDiagramStore((s) => s.setSplitNotice);
  const clearOverrides = useDiagramStore((s) => s.clearOverrides);
  const [fixing, setFixing] = useState(false);
  const [fixStage, setFixStage] = useState('');
  const [fixError, setFixError] = useState<string | null>(null);
  const [splitting, setSplitting] = useState(false);
  const [takingAWhile, setTakingAWhile] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setTakingAWhile(false);
    if (!fixing) return;
    const timer = setTimeout(() => setTakingAWhile(true), SLOW_REPLY_MS);
    return () => clearTimeout(timer);
  }, [fixing, fixStage]);

  const showSplitLayer = isComplexityError(errors);
  const title = showSplitLayer
    ? 'Diagram rendering stopped — diagram is too complex'
    : 'Diagram rendering error — DSL syntax/format issue detected';

  const currentModel =
    providerUsesCustomModel(provider.provider)
      ? (provider.customModel ?? provider.model)
      : provider.model;

  const onAiFix = async () => {
    if (!dsl.trim() || fixing) return;
    const asked = fixTarget();

    // flushSync forces React to paint the loading state before any async work.
    // Without this, React 18 automatic batching merges setFixing(true) and
    // setFixing(false) into a single paint so the animation never appears.
    const ac = new AbortController();
    abortRef.current = ac;
    flushSync(() => {
      setFixing(true);
      setFixError(null);
      setFixStage('Connecting to AI…');
    });

    try {
      // Use the repair endpoint — it patches only the broken lines rather than
      // regenerating a full plan, so all comments, ordering, and structure are preserved.
      const res = await fetch('/api/agent/repair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: provider.provider,
          model: currentModel,
          apiKey: provider.apiKey || undefined,
          endpoint: provider.endpoint || undefined,
          dsl,
        }),
        signal: ac.signal,
      });

      if (!res.ok || !res.body) {
        const msg = await readErrorMessage(res);
        flushSync(() => setFixError(msg));
        return;
      }

      let resultDsl: string | null = null;
      let streamErr: string | null = null;

      await readAgentStream(res.body, (ev) => {
        if (ev.type === 'stage' && ev.status === 'start') {
          setFixStage(ev.message ?? ev.stage);
        } else if (ev.type === 'result') {
          resultDsl = ev.dsl;
        } else if (ev.type === 'error') {
          streamErr = ev.message;
        }
      });

      if (streamErr) {
        flushSync(() => setFixError(streamErr!));
        return;
      }
      if (!resultDsl) {
        flushSync(() => setFixError('AI did not return a fixed diagram.'));
        return;
      }

      const refusal = fixRefusal(asked);
      if (refusal) {
        flushSync(() => setFixError(refusal));
        return;
      }

      // Typing while the fix ran would be lost if the repaired text replaced it: keep the edit and ask for the fix again.
      if (useDiagramStore.getState().dslText !== dsl) {
        flushSync(() => setFixError('The diagram changed while AI Fix ran, so its fix was not applied. Run AI Fix again.'));
        return;
      }

      // Apply the repaired DSL regardless; surface any residual errors so the
      // user can see them in the banner rather than losing all progress.
      const diagram = compile(resultDsl);
      const remaining = diagram.diagnostics.filter((d) => d.severity === 'error').length;
      setDsl(resultDsl);
      if (remaining > 0) {
        flushSync(() =>
          setFixError(`${remaining} error(s) persist after repair — check the Diagnostics tab.`),
        );
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        const msg = err instanceof Error ? err.message : String(err);
        flushSync(() => setFixError(msg));
      }
    } finally {
      abortRef.current = null;
      setFixing(false);
      setFixStage('');
      setTakingAWhile(false);
    }
  };

  const onStopFix = () => {
    abortRef.current?.abort();
  };

  const onSplitLayer = () => {
    // The text in the editor is the source, so split what is there now, not the last diagram that drew.
    const diagram = compile(dsl);
    if (!dsl.trim() || splitting || fixing) return;

    setSplitting(true);
    try {
      // Derive a meaningful base name: use the active layer name unless it's
      // 'overview', in which case fall back to the diagram title or 'Layer'.
      const baseName =
        activeLayer && activeLayer !== 'overview'
          ? activeLayer
          : diagram.meta.title?.trim() || 'Layer';

      const result = splitDiagramIntoLayers(diagram, baseName);
      const subLayers = result.layers;
      if (subLayers.length === 0) {
        // Say why, in the banner, and keep the diagram as it is.
        setFixError(result.reason ?? 'The diagram could not be split.');
        return;
      }

      try {
        addSubLayers(subLayers);
      } catch (err) {
        setFixError(`The diagram could not be split. ${err instanceof Error ? err.message : String(err)}`);
        return;
      }

      // Arrows whose ends ended up in different parts are not drawn; the person must be told, since the banner closes.
      setSplitNotice(
        result.droppedEdges > 0
          ? `Split into ${subLayers.length} parts. ${result.droppedEdges} ${result.droppedEdges === 1 ? 'arrow' : 'arrows'} between parts ${result.droppedEdges === 1 ? 'is' : 'are'} not drawn. ${result.droppedEdges === 1 ? 'It is' : 'They are'} listed as comments at the end of each part.`
          : null,
      );

      // Remove the original (error-bearing) layer so it doesn't persist in the
      // tab bar. Only applies to named layers — the overview is never removed.
      if (activeLayer && activeLayer !== 'overview') {
        removeLayer(activeLayer);
      }

      // Navigate to the first sub-layer so the user sees the result immediately
      const first = subLayers[0];
      if (!first) return;
      clearOverrides();
      setActiveLayer(first.name);
      setDsl(first.dsl);
      onDismiss();
    } finally {
      setSplitting(false);
    }
  };

  return (
    // slate-950 / slate-900 are hardcoded — ink-* flips to near-white in light theme
    // onPointerDown stops propagation so the canvas wrapper's setPointerCapture doesn't
    // redirect the click event away from the buttons inside this overlay.
    <div
      className="absolute inset-x-3 top-3 z-20 rounded-xl border border-danger/50 bg-ink-950/95 shadow-xl backdrop-blur-sm"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-start gap-3 px-3 py-2.5">
        <AlertTriangle size={14} className="mt-0.5 flex-shrink-0 text-danger" />

        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold text-danger">{title}</div>

          {/* Full error messages — no truncation */}
          <div className="mt-1 max-h-40 space-y-0.5 overflow-y-auto">
            {errors.map((e, i) => (
              <div key={i} className="break-words font-mono text-[13px] text-ink-400">
                {e}
              </div>
            ))}
          </div>

          {/* Live fix progress — always dark regardless of app theme */}
          {fixing && (
            <div className="mt-2 rounded-md border border-ink-700/60 bg-ink-900/80 px-2.5 py-1.5">
              <div className="flex items-center gap-2">
                <div className="flex gap-0.5">
                  <span
                    className="h-1.5 w-1.5 animate-bounce rounded-full bg-accent"
                    style={{ animationDelay: '0ms' }}
                  />
                  <span
                    className="h-1.5 w-1.5 animate-bounce rounded-full bg-accent"
                    style={{ animationDelay: '150ms' }}
                  />
                  <span
                    className="h-1.5 w-1.5 animate-bounce rounded-full bg-accent"
                    style={{ animationDelay: '300ms' }}
                  />
                </div>
                <div className="flex-1 truncate text-[13px] text-ink-300">
                  {fixStage || 'Working…'}
                </div>
              </div>
              {takingAWhile && (
                <p role="status" className="mt-1 text-[13px] text-ink-400">The model is taking a while. You can stop it.</p>
              )}
            </div>
          )}

          {/* Error feedback box */}
          {fixError && !fixing && (
            <div className="mt-2 rounded-md border border-danger/40 bg-danger/60 px-2.5 py-1.5 text-[13px] text-danger">
              {fixError}
            </div>
          )}
        </div>

        <div className="flex flex-shrink-0 items-center gap-2">
          {/* Split Layer — only shown for complexity / ELK errors, not plain syntax errors */}
          {showSplitLayer && (
            <IconButton
              icon={Layers}
              label="Split Layer"
              tip="Split this diagram into smaller sub-layers within the complexity limit"
              tone="warn"
              busy={splitting}
              onClick={onSplitLayer}
              disabled={fixing || !diagram}
            />
          )}
          <Button tone="go" filled icon={Wand2} busy={fixing} onClick={onAiFix} disabled={splitting || !dsl.trim()}>
            {fixing ? 'Fixing…' : 'AI Fix'}
          </Button>
          {fixing && (
            <IconButton icon={Square} label="Stop AI Fix" tip="Stop AI Fix" tone="stop" onClick={onStopFix} />
          )}
          <IconButton icon={X} label="Dismiss error" tone="plain" size="sm" onClick={onDismiss} disabled={fixing || splitting} />
        </div>
      </div>
    </div>
  );
}
