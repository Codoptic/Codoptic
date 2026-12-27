'use client';

import { RotateCw } from 'lucide-react';
import { Button } from './Button';

/** A failed action: danger tone, announced at once, with a retry when one can help. */
export function ErrorLine({ message, onRetry, className = '' }: { message: string | null | undefined; onRetry?: () => void; className?: string }) {
  if (!message) return null;
  return (
    <div role="alert" className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] leading-5 text-danger ${className}`}>
      <span className="min-w-0 break-words">{message}</span>
      {onRetry && (
        <Button icon={RotateCw} tone="go" onClick={onRetry} className="min-h-8 px-2 text-[13px]">
          Try again
        </Button>
      )}
    </div>
  );
}
