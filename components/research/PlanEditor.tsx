'use client';

import { useState } from 'react';
import { ArrowUp, Plus, X } from 'lucide-react';
import { Button, IconButton, field } from '@/components/ui';

/** The plan before any page is read: reword, remove or add a question, then start. */
export function PlanEditor({ questions, busy, onStart }: { questions: string[]; busy: boolean; onStart: (questions: string[]) => void }) {
  const [items, setItems] = useState(() => questions.map((text, id) => ({ id, text })));
  const kept = items.map((item) => item.text.trim()).filter(Boolean);
  return (
    <section aria-labelledby="plan-heading" className="space-y-3 border-b border-ink-700 py-4">
      <h2 id="plan-heading" className="text-sm font-semibold text-ink-100">What will be researched</h2>
      <ol className="space-y-2">
        {items.map((item, index) => (
          <li key={item.id} className="flex items-start gap-1">
            <textarea
              rows={2}
              maxLength={400}
              aria-label={`Question ${index + 1}`}
              value={item.text}
              onChange={(event) => setItems((all) => all.map((other) => (other.id === item.id ? { ...other, text: event.target.value } : other)))}
              className={`${field} min-h-11 resize-y py-2`}
            />
            <IconButton icon={X} label={`Remove question ${index + 1}`} tip="Remove" onClick={() => setItems((all) => all.filter((other) => other.id !== item.id))} />
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <IconButton icon={Plus} label="Add a question" tip="Add a question" disabled={items.length >= 20} onClick={() => setItems((all) => [...all, { id: Math.max(-1, ...all.map((item) => item.id)) + 1, text: '' }])} />
        <Button tone="go" filled icon={ArrowUp} busy={busy} disabled={!kept.length} onClick={() => onStart(kept)} className="min-h-11">Start research</Button>
      </div>
    </section>
  );
}
