'use client';

import { RotateCw } from 'lucide-react';
import { IconButton } from './Button';

/** A failed action: danger tone, announced at once, with a retry when one can help. */
export function ErrorLine({ message, onRetry, className = '' }: { message: string | null | undefined; onRetry?: () => void; className?: string }) {
  if (!message) return null;
  return (
    <div role="alert" className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] leading-5 text-danger ${className}`}>
      <span className="min-w-0 break-words">{message}</span>
      {onRetry && (
        <IconButton icon={RotateCw} tone="warn" label="Try again" tip="Try again" onClick={onRetry} />
      )}
    </div>
  );
}
