import { UndoLine } from '@/components/ui/UndoLine';
import type { FeedStep } from '@/lib/remote/types';
import { send } from './connection';

/**
 * The Undo under a phone step for a memory the run saved or forgot. The phone only asks: the Mac checks the memory is still
 * as the change left it, so a memory changed since is left alone and the reason comes back here.
 */
export function MemoryStepUndo({ runId, undo }: { runId: string; undo: NonNullable<FeedStep['undo']> }) {
  return (
    <UndoLine
      undo={undo}
      onUndo={async (token) => {
        const result = await send('act', { do: 'memory.undo', runId, token });
        return result.ok ? null : result.said;
      }}
    />
  );
}
