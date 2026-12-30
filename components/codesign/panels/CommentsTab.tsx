'use client';

import type { PanelProps } from '@/components/codesign/editor/panels/types';
import { CommentsPanel } from './CommentsPanel';

/** The Comments tab: comments on the board, with replies, resolve and reopen, and sending them to the chat as words to read first. */
export function CommentsTab({ design, board, selected, select, apply, draft }: PanelProps) {
  return <CommentsPanel design={design} boardId={board} selected={selected} select={select} apply={apply} draft={draft} />;
}
