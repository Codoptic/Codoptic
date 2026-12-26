'use client';

import { Camera, ChevronRight, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { IconButton } from '@/components/ui';
import type { AgentTimelineItem } from './agentTimeline';

type EvidenceItem = Extract<AgentTimelineItem, { kind: 'evidence' }>;

/** The stored screenshot, served by the run's own guarded route (it only serves files the run recorded). */
export function screenshotSrc(runId: string, artifactId: string): string {
  return `/api/code-space/runs/${encodeURIComponent(runId)}/screenshots/${encodeURIComponent(artifactId)}`;
}

/** "3 pictures, 1 page message": what the browser showed, folded. Opened, the pictures are in a row and the messages below. */
export function BrowserEvidenceGroup({ items }: { items: EvidenceItem[] }) {
  const pictures = items.filter((item) => item.evidence.kind === 'screenshot');
  const messages = items.filter((item) => item.evidence.kind === 'console');
  const lines = messages.reduce((sum, item) => sum + (item.evidence.kind === 'console' ? item.evidence.lines.length + item.evidence.omitted : 0), 0);
  const errors = messages.some((item) => item.evidence.kind === 'console' && item.evidence.lines.some((line) => line.levelLabel === 'Error'));
  const words = [pictures.length && `${pictures.length} picture${pictures.length === 1 ? '' : 's'}`, lines && `${lines} page message${lines === 1 ? '' : 's'}`].filter(Boolean).join(', ');
  const [open, setOpen] = useState(false);
  return (
    <div className="min-w-0 max-w-full">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="ui-target inline-flex min-h-8 max-w-full items-center gap-2 rounded-lg px-1 text-[13px] leading-5 text-ink-400 hover:text-ink-200">
        <Camera size={16} aria-hidden className={errors ? 'text-danger' : ''} />
        <span className="truncate">{words}{errors ? ', with errors' : ''}</span>
        <ChevronRight size={16} aria-hidden className={`shrink-0 transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && (
        <div className="mt-1 space-y-2">
          {pictures.length > 0 && <ul aria-label="Pictures of the page" className="flex gap-2 overflow-x-auto pb-1">{pictures.map((item) => <li key={item.id} className="w-36 shrink-0"><ScreenshotCard item={item} small /></li>)}</ul>}
          {messages.map((item) => <ConsoleCard key={item.id} item={item} />)}
        </div>
      )}
    </div>
  );
}

/** The agent's browser evidence in the run timeline: a screenshot thumbnail, or console lines in a collapsed list. */
export function BrowserEvidenceCard({ item }: { item: EvidenceItem }) {
  if (item.evidence.kind === 'screenshot') return <ScreenshotCard item={item} />;
  return <ConsoleCard item={item} />;
}

function ScreenshotCard({ item, small = false }: { item: EvidenceItem; small?: boolean }) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  if (item.evidence.kind !== 'screenshot') return null;
  const { runId, artifactId, url } = item.evidence;
  const label = item.title;
  const src = screenshotSrc(runId, artifactId);
  return (
    <div className={small ? 'min-w-0' : 'min-w-0 max-w-full overflow-hidden rounded-lg border border-ink-700 bg-ink-900 px-3 py-2'}>
      {!small && <div className="break-words text-[13px] font-medium leading-5 text-ink-300">{label}</div>}
      {url ? <div title={url} className={`text-[13px] leading-5 text-ink-400 ${small ? 'truncate' : 'break-all'}`}>{small ? url.replace(/^https?:\/\//, '') : url}</div> : null}
      {failed ? (
        <p className="mt-2 text-[13px] leading-5 text-danger">This screenshot is no longer available.</p>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen(true)}
          aria-label={`Open screenshot: ${label}`}
          className={`block max-w-[240px] overflow-hidden rounded border border-ink-700 ${small ? 'mt-1 h-24 w-full' : 'mt-2'} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-cool`}
        >
          {/* The button carries the name; the picture is decoration here. */}
          <img src={src} alt="" loading="lazy" onError={() => setFailed(true)} className={small ? 'block h-full w-full object-cover object-top' : 'block h-auto w-full'} />
        </button>
      )}
      {open ? (
        <ScreenshotDialog
          src={src}
          label={label}
          onClose={() => {
            setOpen(false);
            triggerRef.current?.focus();
          }}
        />
      ) : null}
    </div>
  );
}

function ScreenshotDialog({ src, label, onClose }: { src: string; label: string; onClose: () => void }) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex max-h-full max-w-full flex-col gap-2 overflow-hidden rounded-lg border border-ink-700 bg-ink-900 p-3"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
          } else if (event.key === 'Tab') {
            // The close button is the only control here, so focus stays on it.
            event.preventDefault();
            closeRef.current?.focus();
          }
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="min-w-0 break-words text-[13px] font-medium text-ink-300">
            {label}
          </h2>
          <IconButton ref={closeRef} icon={X} label="Close" onClick={onClose} />
        </div>
        <div className="min-h-0 overflow-auto">
          <img src={src} alt={label} className="block h-auto max-h-[75vh] w-auto max-w-full" />
        </div>
      </div>
    </div>
  );
}

function ConsoleCard({ item }: { item: EvidenceItem }) {
  if (item.evidence.kind !== 'console') return null;
  const { lines, omitted } = item.evidence;
  return (
    <details className="min-w-0 max-w-full overflow-hidden rounded-lg border border-ink-700 bg-ink-900 px-3 py-2">
      <summary className="cursor-pointer break-words text-[13px] font-medium leading-5 text-ink-300">{item.title}</summary>
      <ol className="mt-2 space-y-1">
        {lines.map((line, index) => (
          <li key={index} className="flex min-w-0 gap-2 text-[13px] leading-5">
            <span className="w-16 shrink-0 font-medium text-ink-300">{line.levelLabel}</span>
            {/* Page text is plain text: React escapes it, and it is never read as markup. */}
            <span className="min-w-0 whitespace-pre-wrap break-words text-ink-400">{line.text}</span>
          </li>
        ))}
      </ol>
      {omitted > 0 ? <p className="mt-2 text-[13px] leading-5 text-ink-400">{omitted} more line{omitted === 1 ? '' : 's'} not shown.</p> : null}
    </details>
  );
}
