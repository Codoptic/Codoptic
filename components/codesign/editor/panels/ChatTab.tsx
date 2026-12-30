'use client';

import { useMemo } from 'react';
import { ChatPanel } from '../../chat/ChatPanel';
import { offeredKind } from '../../home/homeClient';
import type { PanelProps } from './types';

/** The chat slot. The panel reads the selection when each message is sent, so the agent sees what is open now. */
export function ChatTab({ design, board, selected, draftText }: PanelProps) {
  const element = selected[0] ?? null;
  const scope = useMemo(() => () => ({ boardId: board ?? undefined, selectedId: element ?? undefined, lastSeenRevision: design.revision, kind: offeredKind(design.id) }), [board, element, design.revision, design.id]);
  return (
    <div className="flex h-full min-h-0 flex-col px-2 pb-2 md:min-h-[320px]">
      <ChatPanel designId={design.id} scope={scope} draft={draftText} />
    </div>
  );
}
