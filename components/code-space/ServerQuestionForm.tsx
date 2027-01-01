'use client';

import { useId, useState } from 'react';
import { Send, X } from 'lucide-react';
import { Button } from '@/components/ui';
import type { QuestionField } from '@/lib/code-space/runtime/mcp/serverQuestion';

const DEFAULT_LABELS = { send: 'Send answer', decline: 'Decline' };

const FIELD = 'min-h-11 w-full rounded-lg border border-ink-600 bg-ink-950 px-3 text-base text-ink-100 disabled:opacity-50';

/**
 * A tool server's question, on the Mac and on the phone. The answer goes to that server exactly as typed; what is missing is said
 * here, and the server's rules are checked again before it is sent on.
 */
export function ServerQuestionForm({ question, disabled, onSend, onDecline, labels = DEFAULT_LABELS }: { question: { server: string; message: string; fields: unknown[] }; disabled: boolean; onSend: (values: Record<string, unknown>) => void; onDecline: () => void; labels?: { send: string; decline: string } }) {
  const fields = question.fields as QuestionField[];
  const [values, setValues] = useState<Record<string, string>>({});
  const [missing, setMissing] = useState<QuestionField | null>(null);
  const problemId = useId();
  const send = (event: React.FormEvent) => {
    event.preventDefault();
    const empty = fields.find((field) => field.required && !values[field.name]) ?? null;
    setMissing(empty);
    if (empty) return;
    onSend(Object.fromEntries(fields.filter((field) => values[field.name]).map((field) => {
      const raw = values[field.name]!;
      return [field.name, field.kind === 'number' ? Number(raw) : field.kind === 'yesno' ? raw === 'yes' : raw];
    })));
  };
  return (
    <form onSubmit={send} noValidate className="grid gap-3" aria-label={`Question from ${question.server}`}>
      {question.message && <p className="whitespace-pre-line break-words text-ink-100">{question.message}</p>}
      {fields.map((field) => {
        const flagged = missing?.name === field.name;
        const shared = { value: values[field.name] ?? '', disabled, className: FIELD, 'aria-invalid': flagged || undefined, 'aria-describedby': flagged ? problemId : undefined, onChange: (event: { target: { value: string } }) => setValues((current) => ({ ...current, [field.name]: event.target.value })) };
        const options = field.kind === 'choice' ? field.options.map((option) => [option, option]) : field.kind === 'yesno' ? [['yes', 'Yes'], ['no', 'No']] : null;
        return (
          <label key={field.name} className="grid gap-1">
            <span className="text-sm font-medium text-ink-200">{field.title}{field.required ? '' : ' (optional)'}</span>
            {options ? (
              <select {...shared}>
                <option value="">Choose</option>
                {options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            ) : (
              <input {...shared} type={field.kind === 'number' ? 'number' : 'text'} step={field.kind === 'number' ? (field.integer ? 1 : 'any') : undefined} maxLength={field.kind === 'text' ? field.maxLength : undefined} />
            )}
          </label>
        );
      })}
      {missing && <p id={problemId} role="alert" className="text-[13px] text-danger">{missing.title} is needed.</p>}
      {disabled && <p role="status" className="text-sm text-ink-400">Answer after the request in progress finishes.</p>}
      <div className="flex gap-2">
        <Button icon={X} disabled={disabled} onClick={onDecline}>{labels.decline}</Button>
        <Button type="submit" icon={Send} tone="go" filled disabled={disabled}>{labels.send}</Button>
      </div>
      <p className="text-sm text-ink-400">Your answer goes to this server.</p>
    </form>
  );
}
