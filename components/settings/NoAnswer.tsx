import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui';

/** A section whose first question to the server failed. */
export function NoAnswer({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="space-y-3">
      <p className="text-sm text-danger">Codoptic did not answer. Check that it is still running on this Mac.</p>
      <Button icon={RefreshCw} onClick={onRetry}>Try again</Button>
    </div>
  );
}
