'use client';

import { useMemo } from 'react';
import { ChatPanel } from '../../chat/ChatPanel';
import { offeredKind } from '../../home/homeClient';
import type { PanelProps } from './types';

/** The chat slot. The panel reads the selection when each message is sent, so the agent sees what is open now. */
export function ChatTab({ design, board, selected, draftText }: PanelProps) {
  const element = selected[0] ?? null;
  // The board open now, read at each send: its kind, and whether it has anything on it yet (an empty board is offered starts).
  const scope = useMemo(() => () => {
    // With one board there is no other it could be about, whether or not it is selected.
    const open = design.boards.find((b) => b.id === board) ?? (design.boards.length === 1 ? design.boards[0] : undefined);
    return { boardId: open?.id, selectedId: element ?? undefined, lastSeenRevision: design.revision, kind: offeredKind(design.id), boardKind: open?.kind, boardEmpty: open ? open.root.children.length === 0 : undefined };
  }, [board, element, design]);
  return (
    <div className="flex h-full min-h-0 flex-col px-2 pb-2 md:min-h-[320px]">
      <ChatPanel designId={design.id} scope={scope} draft={draftText} />
    </div>
  );
}
