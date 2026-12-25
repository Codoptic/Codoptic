'use client';

import { createPortal } from 'react-dom';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpenText, Download, FileCode2, ImageIcon, Layers3 } from 'lucide-react';
import type { RefObject } from 'react';
import { type DiagramCanvasHandle } from '@/components/diagram/DiagramCanvas';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import { Button, Dialog } from '@/components/ui';
import { useDiagramStore } from '@/lib/state/store';
import { serializeSvg } from '@/lib/export/svg';
import { svgMarkupToPngBlob } from '@/lib/export/png';
import { instructionPdfBlob } from '@/lib/export/instructionPdf';
import { downloadExportFiles, type ExportFile } from '@/lib/export/archive';
import { compile } from '@/lib/dsl/compiler';
import { runLayout } from '@/lib/layout/strategies';
import { renderSvg } from '@/lib/render/svgString';

type DiagramExportFormat = 'png' | 'svg';
type TextExportFormat = 'txt' | 'md';
type InstructionExportFormat = 'txt' | 'pdf';
type DiagramScope = 'current' | 'all';

interface ExportDialogProps {
  open: boolean;
  onClose: () => void;
  diagramRef: RefObject<DiagramCanvasHandle | null>;
  dslText: string;
  instructionMarkdown: string;
  theme: 'dark' | 'light';
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'diagram';
}

function markdownCodeFence(title: string, dslText: string): string {
  return `# ${title}\n\n\`\`\`dsl\n${dslText.trimEnd()}\n\`\`\`\n`;
}

function RadioChoice({
  name,
  value,
  checked,
  label,
  onChange,
}: {
  name: string;
  value: string;
  checked: boolean;
  label: string;
  onChange: (value: string) => void;
}) {
  return (
    <label
      className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm transition ${
        checked
          ? 'border-accent/60 bg-accent/10 text-ink-100'
          : 'border-ink-700 bg-ink-850 text-ink-300 hover:border-accent/40 hover:text-ink-100'
      }`}
    >
      <input
        checked={checked}
        className="h-4 w-4 accent-[rgb(var(--accent))]"
        name={name}
        onChange={() => onChange(value)}
        type="radio"
        value={value}
        aria-label={label}
      />
      <span>{label}</span>
    </label>
  );
}

export function ExportDialog({ open, onClose, diagramRef, dslText, instructionMarkdown, theme }: ExportDialogProps) {
  const multiLayer = useDiagramStore((s) => s.multiLayer);
  const activeLayer = useDiagramStore((s) => s.activeLayer);
  const layoutStrategy = useDiagramStore((s) => s.layoutStrategy);
  const [diagramFormat, setDiagramFormat] = useState<DiagramExportFormat>('png');
  const [diagramScope, setDiagramScope] = useState<DiagramScope>('current');
  const [includeCode, setIncludeCode] = useState(false);
  const [codeFormat, setCodeFormat] = useState<TextExportFormat>('txt');
  const [includeInstructions, setIncludeInstructions] = useState(false);
  const [instructionFormat, setInstructionFormat] = useState<InstructionExportFormat>('pdf');
  const [isExporting, setIsExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const instructionPreviewRef = useRef<HTMLDivElement>(null);
  const hasInstructionContent = instructionMarkdown.trim().length > 0;
  const hasMultiLayer = Boolean(multiLayer);

  useEffect(() => {
    if (!open) return;
    setDiagramFormat('png');
    setDiagramScope('current');
    setIncludeCode(false);
    setCodeFormat('txt');
    setIncludeInstructions(false);
    setInstructionFormat('pdf');
    setError(null);
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const selectedCount = useMemo(() => {
    const diagramCount = hasMultiLayer && diagramScope === 'all' ? 1 + (multiLayer?.layers.length ?? 0) : 1;
    const codeCount = includeCode
      ? hasMultiLayer && diagramScope === 'all'
        ? 1 + (multiLayer?.layers.length ?? 0)
        : 1
      : 0;
    const instructionCount = includeInstructions && hasInstructionContent ? 1 : 0;
    return diagramCount + codeCount + instructionCount;
  }, [diagramScope, hasInstructionContent, hasMultiLayer, includeCode, includeInstructions, multiLayer]);

  const buildLayerSvg = async (name: string, dsl: string, currentSvg?: SVGSVGElement | null): Promise<string> => {
    if (currentSvg && name === activeLayer) {
      return serializeSvg(currentSvg, { includeBackground: true });
    }

    const diagram = compile(dsl, dsl);
    const layout = await runLayout(diagram, layoutStrategy);
    return renderSvg(diagram, layout, { withBackground: true });
  };

  const buildExportFiles = async (): Promise<ExportFile[]> => {
    const files: ExportFile[] = [];
    const currentSvg = diagramRef.current?.getSvg() ?? null;
    const currentBase = hasMultiLayer ? slugify(activeLayer) : 'diagram';

    const diagramEntries =
      hasMultiLayer && diagramScope === 'all' && multiLayer
        ? [
            { name: 'overview', dsl: multiLayer.overview.dsl },
            ...multiLayer.layers.map((layer) => ({ name: layer.name, dsl: layer.dsl })),
          ]
        : [{ name: currentBase, dsl: dslText }];

    const diagramTasks = await Promise.all(
      diagramEntries.map(async (entry) => {
        const svg = await buildLayerSvg(entry.name, entry.dsl, currentSvg);
        if (diagramFormat === 'png') {
          return {
            name: `${slugify(entry.name)}.png`,
            content: await svgMarkupToPngBlob(svg, { includeBackground: true, scale: 2 }),
          } satisfies ExportFile;
        }
        return {
          name: `${slugify(entry.name)}.svg`,
          content: svg,
          mimeType: 'image/svg+xml;charset=utf-8',
        } satisfies ExportFile;
      }),
    );
    files.push(...diagramTasks);

    if (includeCode) {
      const codeEntries =
        hasMultiLayer && diagramScope === 'all' && multiLayer
          ? [
              { name: 'overview', dsl: multiLayer.overview.dsl },
              ...multiLayer.layers.map((layer) => ({ name: layer.name, dsl: layer.dsl })),
            ]
          : [{ name: currentBase, dsl: dslText }];

      for (const entry of codeEntries) {
        const base = slugify(entry.name);
        if (codeFormat === 'md') {
          files.push({
            name: `${base}-code.md`,
            content: markdownCodeFence(entry.name, entry.dsl),
            mimeType: 'text/markdown;charset=utf-8',
          });
        } else {
          files.push({
            name: `${base}-code.txt`,
            content: entry.dsl,
            mimeType: 'text/plain;charset=utf-8',
          });
        }
      }
    }

    if (includeInstructions && hasInstructionContent) {
      if (instructionFormat === 'txt') {
        files.push({
          name: 'instruction-guide.txt',
          content: instructionMarkdown,
          mimeType: 'text/plain;charset=utf-8',
        });
      } else {
        const node = instructionPreviewRef.current;
        if (!node) throw new Error('Instruction preview is not ready.');
        files.push({
          name: 'instruction-guide.pdf',
          content: await instructionPdfBlob(node, theme),
          mimeType: 'application/pdf',
        });
      }
    }

    return files;
  };

  const exportSelected = async () => {
    setError(null);
    setIsExporting(true);
    try {
      const files = await buildExportFiles();
      if (files.length === 0) throw new Error('Nothing was selected to export.');
      // Motivation vs Logic: when the export expands into several artifacts, the browser should receive one archive instead of a burst of separate downloads so the user's chosen bundle stays together.
      await downloadExportFiles(files, 'codoptic-export.zip');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setIsExporting(false);
    }
  };

  if (!open) return null;

  return createPortal(
    <>
      <Dialog
        title="Export"
        description="Choose the artifacts to download"
        onClose={onClose}
        width={672}
        actions={
          <>
            <span className="mr-auto text-xs text-ink-400">
              {selectedCount} file{selectedCount === 1 ? '' : 's'} selected
              {selectedCount > 1 ? ' · zip bundle' : ''}
            </span>
            <Button onClick={onClose}>Cancel</Button>
            <Button tone="go" filled icon={Download} busy={isExporting} onClick={exportSelected}>
              {isExporting ? 'Exporting…' : 'Export'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {hasMultiLayer && (
            <section className="rounded-lg border border-ink-700 bg-ink-950/40 p-3">
              <div className="mb-3 flex items-center gap-2 text-[13px] text-ink-400">
                <Layers3 size={13} />
                Layer scope
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <RadioChoice
                  name="diagram-scope"
                  value="current"
                  checked={diagramScope === 'current'}
                  label="This layer"
                  onChange={(value) => setDiagramScope(value as DiagramScope)}
                />
                <RadioChoice
                  name="diagram-scope"
                  value="all"
                  checked={diagramScope === 'all'}
                  label="All layers"
                  onChange={(value) => setDiagramScope(value as DiagramScope)}
                />
              </div>
              <p className="mt-2 text-[13px] leading-5 text-ink-400">
                This layer exports the diagram you are actively viewing. All layers exports the overview and every
                layer together.
              </p>
            </section>
          )}

          <section className="rounded-lg border border-ink-700 bg-ink-950/40 p-3">
            <div className="mb-3 flex items-center gap-2 text-[13px] text-ink-400">
              <ImageIcon size={13} />
              Diagram
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <RadioChoice
                name="diagram-format"
                value="png"
                checked={diagramFormat === 'png'}
                label="PNG"
                onChange={(value) => setDiagramFormat(value as DiagramExportFormat)}
              />
              <RadioChoice
                name="diagram-format"
                value="svg"
                checked={diagramFormat === 'svg'}
                label="SVG"
                onChange={(value) => setDiagramFormat(value as DiagramExportFormat)}
              />
            </div>
          </section>

          <section className="rounded-lg border border-ink-700 bg-ink-950/40 p-3">
            <div className="flex items-center gap-2 text-[13px] text-ink-400">
              <input
                aria-label="Export code"
                checked={includeCode}
                className="h-4 w-4 rounded border-ink-600 accent-[rgb(var(--accent))]"
                id="export-dialog-code"
                onChange={(event) => setIncludeCode(event.target.checked)}
                type="checkbox"
              />
              <label className="flex items-center gap-2" htmlFor="export-dialog-code">
                <FileCode2 size={13} />
                Code
              </label>
            </div>
            {includeCode && (
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                <RadioChoice
                  name="code-format"
                  value="txt"
                  checked={codeFormat === 'txt'}
                  label="TXT"
                  onChange={(value) => setCodeFormat(value as TextExportFormat)}
                />
                <RadioChoice
                  name="code-format"
                  value="md"
                  checked={codeFormat === 'md'}
                  label="MD"
                  onChange={(value) => setCodeFormat(value as TextExportFormat)}
                />
              </div>
            )}
          </section>

          {hasInstructionContent && (
            <section className="rounded-lg border border-ink-700 bg-ink-950/40 p-3">
              <div className="flex items-center gap-2 text-[13px] text-ink-400">
                <input
                  aria-label="Export instructions"
                  checked={includeInstructions}
                  className="h-4 w-4 rounded border-ink-600 accent-[rgb(var(--accent))]"
                  id="export-dialog-instructions"
                  onChange={(event) => setIncludeInstructions(event.target.checked)}
                  type="checkbox"
                />
                <label className="flex items-center gap-2" htmlFor="export-dialog-instructions">
                  <BookOpenText size={13} />
                  Instructions
                </label>
              </div>
              {includeInstructions && (
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  <RadioChoice
                    name="instruction-format"
                    value="txt"
                    checked={instructionFormat === 'txt'}
                    label="TXT"
                    onChange={(value) => setInstructionFormat(value as InstructionExportFormat)}
                  />
                  <RadioChoice
                    name="instruction-format"
                    value="pdf"
                    checked={instructionFormat === 'pdf'}
                    label="PDF"
                    onChange={(value) => setInstructionFormat(value as InstructionExportFormat)}
                  />
                </div>
              )}
            </section>
          )}

          {error && <div className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">{error}</div>}
        </div>
      </Dialog>
        {hasInstructionContent && (
          <div aria-hidden className="pointer-events-none fixed left-[-10000px] top-0 w-[720px]">
            <article ref={instructionPreviewRef} className="rounded-xl border border-ink-700 bg-ink-900 px-5 py-4 text-sm shadow-inner">
              <MarkdownRenderer markdown={instructionMarkdown} />
            </article>
          </div>
        )}
    </>,
    document.body,
  );
}
