/**
 * Kept only for components/alerts, which still imports from here. New code uses components/ui: Button, Field and field.
 * `primary` is the old way to ask for the filled main action; it maps to tone go. Delete this file once AlertSettingsPage
 * imports from components/ui and drops `primary`.
 */
import type { ComponentProps } from 'react';
import { Button as SharedButton } from '@/components/ui/Button';

export function Button({ primary = false, ...props }: ComponentProps<typeof SharedButton> & { primary?: boolean }) {
  return primary ? <SharedButton tone="go" filled {...props} /> : <SharedButton {...props} />;
}
export { Field, field } from '@/components/ui/Field';
