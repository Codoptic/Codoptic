'use client';

import { createPortal } from 'react-dom';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import { type DiagramCanvasHandle } from '@/components/diagram/DiagramCanvas';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import { Button, Dialog, Segmented, Switch } from '@/components/ui';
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

  // `current` marks the layer on screen: its drawn picture is used as it is, so nothing is laid out again.
  const buildLayerSvg = async (dsl: string, currentSvg?: SVGSVGElement | null, current = false): Promise<string> => {
    if (currentSvg && current) {
      return serializeSvg(currentSvg, { includeBackground: true });
    }

    const diagram = compile(dsl, dsl);
    const layout = await runLayout(diagram, layoutStrategy);
    return renderSvg(diagram, layout, { withBackground: true });
  };

  const buildExportFiles = async (): Promise<ExportFile[]> => {
    if (!dslText.trim()) throw new Error('There is nothing to export yet. Write some diagram text first.');
    const files: ExportFile[] = [];
    const currentSvg = diagramRef.current?.getSvg() ?? null;
    // Layer names are compared raw: the slug is only for the file name.
    const currentName = hasMultiLayer ? activeLayer : 'diagram';

    const diagramEntries =
      hasMultiLayer && diagramScope === 'all' && multiLayer
        ? [
            { name: 'overview', dsl: multiLayer.overview.dsl, current: activeLayer === 'overview' },
            ...multiLayer.layers.map((layer) => ({ name: layer.name, dsl: layer.dsl, current: layer.name === activeLayer })),
          ]
        : [{ name: currentName, dsl: dslText, current: true }];

    // One layout at a time: a timed-out layout stops the shared worker, which would fail the others too.
    const diagramTasks: ExportFile[] = [];
    for (const entry of diagramEntries) {
      diagramTasks.push(await (async (): Promise<ExportFile> => {
        const svg = await buildLayerSvg(entry.dsl, currentSvg, entry.current);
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
      })());
    }
    files.push(...diagramTasks);

    if (includeCode) {
      const codeEntries =
        hasMultiLayer && diagramScope === 'all' && multiLayer
          ? [
              { name: 'overview', dsl: multiLayer.overview.dsl },
              ...multiLayer.layers.map((layer) => ({ name: layer.name, dsl: layer.dsl })),
            ]
          : [{ name: currentName, dsl: dslText }];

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
        if (!node) throw new Error('The instruction guide is not drawn yet. Wait a moment and try again.');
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
        description="What should the download hold?"
        onClose={onClose}
        width={480}
        actions={
          <>
            <span className="mr-auto text-[13px] text-ink-400">
              {selectedCount} file{selectedCount === 1 ? '' : 's'}
              {selectedCount > 1 ? ', in one zip' : ''}
            </span>
            <Button onClick={onClose}>Cancel</Button>
            <Button tone="go" filled icon={Download} busy={isExporting} onClick={exportSelected}>
              {isExporting ? 'Exporting…' : 'Export'}
            </Button>
          </>
        }
      >
        <div className="divide-y divide-ink-700">
          {hasMultiLayer && (
            <Choice title="Layers" hint={diagramScope === 'all' ? 'The overview and every layer' : 'The layer you are looking at'}>
              <Segmented label="Layers" value={diagramScope} onChange={setDiagramScope} options={[{ id: 'current', label: 'This one' }, { id: 'all', label: 'All' }]} />
            </Choice>
          )}
          <Choice title="Picture" hint={diagramFormat === 'svg' ? 'Stays sharp at any size' : 'Opens anywhere'}>
            <Segmented label="Picture format" value={diagramFormat} onChange={setDiagramFormat} options={[{ id: 'png', label: 'PNG' }, { id: 'svg', label: 'SVG' }]} />
          </Choice>
          <div className="space-y-2 py-3">
            <Switch label="Diagram code" hint="Include the text the diagram is drawn from" checked={includeCode} onChange={setIncludeCode} />
            {includeCode && <Segmented label="Code format" className="w-fit" value={codeFormat} onChange={setCodeFormat} options={[{ id: 'txt', label: 'Text' }, { id: 'md', label: 'Markdown' }]} />}
          </div>
          {hasInstructionContent && (
            <div className="space-y-2 py-3">
              <Switch label="Step-by-step guide" checked={includeInstructions} onChange={setIncludeInstructions} />
              {includeInstructions && <Segmented label="Guide format" className="w-fit" value={instructionFormat} onChange={setInstructionFormat} options={[{ id: 'txt', label: 'Text' }, { id: 'pdf', label: 'PDF' }]} />}
            </div>
          )}
          {error && <p role="alert" className="py-3 text-[13px] text-danger">{error}</p>}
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

function Choice({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div>
        <p className="text-sm font-medium text-ink-100">{title}</p>
        <p className="text-[13px] text-ink-400">{hint}</p>
      </div>
      {children}
    </div>
  );
}
