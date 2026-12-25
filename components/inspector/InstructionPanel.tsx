'use client';

import { useRef, useState } from 'react';
import { FileDown, FileText } from 'lucide-react';
import { IconButton } from '@/components/ui';
import { useDiagramStore } from '@/lib/state/store';
import { downloadTextFile } from '@/lib/export/download';
import { downloadInstructionPdf } from '@/lib/export/instructionPdf';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';

export function InstructionPanel() {
  const instructionMarkdown = useDiagramStore((s) => s.instructionMarkdown);
  const theme = useDiagramStore((s) => s.theme);
  const contentRef = useRef<HTMLDivElement>(null);
  const [isExportingPdf, setIsExportingPdf] = useState(false);

  const onDownloadMarkdown = () => {
    if (!instructionMarkdown.trim()) return;
    downloadTextFile(instructionMarkdown, 'instruction-guide.md', 'text/markdown;charset=utf-8');
  };

  const onDownloadPdf = async () => {
    const node = contentRef.current;
    if (!node || !instructionMarkdown.trim()) return;
    setIsExportingPdf(true);
    try {
      await downloadInstructionPdf(node, 'instruction-guide.pdf', theme);
    } finally {
      setIsExportingPdf(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-12 items-center gap-1 border-b border-ink-700 px-4">
        <h3 className="mr-auto text-sm font-semibold text-ink-100">Step-by-step guide</h3>
        <IconButton icon={FileText} label="Download the guide as Markdown" tip="Download Markdown" tone="good" disabled={!instructionMarkdown.trim()} onClick={onDownloadMarkdown} />
        <IconButton icon={FileDown} label="Download the guide as PDF" tip="Download PDF" tone="good" busy={isExportingPdf} disabled={!instructionMarkdown.trim() || isExportingPdf} onClick={onDownloadPdf} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {instructionMarkdown.trim() ? (
          <article ref={contentRef} className="text-sm">
            <MarkdownRenderer markdown={instructionMarkdown} />
          </article>
        ) : (
          <p className="mx-auto max-w-xs py-10 text-center text-[13px] leading-6 text-ink-400">Turn on the guide when you generate a diagram, and its steps appear here.</p>
        )}
      </div>
    </div>
  );
}
