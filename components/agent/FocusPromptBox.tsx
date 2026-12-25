'use client';

import { Field, field } from '@/components/ui';
import { useDiagramStore } from '@/lib/state/store';

export function FocusPromptBox() {
  const focus = useDiagramStore((s) => s.focusPrompt);
  const setFocus = useDiagramStore((s) => s.setFocusPrompt);
  return (
    <Field label="Focus (optional)">
      <textarea value={focus} onChange={(event) => setFocus(event.target.value)} placeholder="For example: the sign-in flow, or only the main 30 parts" rows={3} className={`${field} py-2`} />
    </Field>
  );
}
