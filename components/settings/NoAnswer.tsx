import { RotateCw } from 'lucide-react';
import { IconButton } from '@/components/ui';

/** A section whose first question to the server failed. */
export function NoAnswer({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="space-y-3">
      <p className="text-sm text-danger">Codoptic did not answer. Check that it is still running on this Mac.</p>
      <IconButton icon={RotateCw} tone="warn" label="Try again" tip="Ask Codoptic again" onClick={onRetry} />
    </div>
  );
}
