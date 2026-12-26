'use client';

import { Download, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, Dialog } from '@/components/ui';

/** Shown as text up to this many characters; the whole file is one save away. */
const TEXT_SHOWN = 200_000;

type Shown = { kind: 'image' | 'pdf'; url: string } | { kind: 'text'; text: string; cut: boolean } | { kind: 'none' };

/** One file a run made or changed: a picture, text or PDF shown here, and always a way to save it to the phone. */
export function FileViewer({ runId, path, onClose }: { runId: string; path: string; onClose: () => void }) {
  const [file, setFile] = useState<{ blob: Blob; name: string } | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let url: string | undefined;
    let gone = false;
    const name = path.split('/').pop() || 'file';
    fetch(`/api/phone/runs/${encodeURIComponent(runId)}/file?path=${encodeURIComponent(path)}`).then(async (answer) => {
      if (!answer.ok) {
        const value = (await answer.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(value?.error?.message ?? 'The file could not be sent to this phone.');
      }
      const blob = await answer.blob();
      if (gone) return;
      setFile({ blob, name });
      const type = answer.headers.get('content-type') ?? '';
      if (type.startsWith('image/')) {
        url = URL.createObjectURL(blob);
        setShown({ kind: 'image', url });
      } else if (type === 'application/pdf') {
        url = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
        setShown({ kind: 'pdf', url });
      } else if (type.startsWith('text/plain')) {
        const text = await blob.slice(0, TEXT_SHOWN).text();
        if (!gone) setShown({ kind: 'text', text, cut: blob.size > TEXT_SHOWN });
      } else setShown({ kind: 'none' });
    }, (error: unknown) => !gone && setProblem(error instanceof Error ? error.message : 'The file could not be sent to this phone.'));
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [runId, path]);

  const save = () => {
    if (!file) return;
    const url = URL.createObjectURL(file.blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  return (
    <Dialog title={path.split('/').pop() || 'File'} description={<span className="break-all font-mono text-[13px]">{path}</span>} onClose={onClose} width={900}
      actions={file ? <Button icon={Download} tone="go" filled className="min-h-12 w-full !text-base" onClick={save}>Save to phone</Button> : undefined}>
      {problem && <p role="alert" className="text-danger">{problem}</p>}
      {!shown && !problem && <p role="status" className="flex items-center gap-2 text-ink-400"><Loader2 size={18} aria-hidden className="animate-spin" />Loading the file…</p>}
      {shown?.kind === 'image' && <img src={shown.url} alt={path.split('/').pop() ?? 'File'} className="mx-auto max-h-[70dvh] max-w-full rounded-lg" />}
      {shown?.kind === 'pdf' && <iframe src={shown.url} title={path.split('/').pop() ?? 'PDF'} className="h-[70dvh] w-full rounded-lg bg-white" />}
      {shown?.kind === 'text' && (
        <>
          <pre className="max-h-[70dvh] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-ink-850 p-3 font-mono text-[13px] leading-5 text-ink-200 [overflow-wrap:anywhere]">{shown.text}</pre>
          {shown.cut && <p className="pt-2 text-sm text-ink-400">Only the start is shown here. Save the file to read all of it.</p>}
        </>
      )}
      {shown?.kind === 'none' && <p className="text-base leading-6 text-ink-300">There is no preview for this kind of file. Save it to the phone to open it.</p>}
    </Dialog>
  );
}
