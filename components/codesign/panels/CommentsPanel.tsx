'use client';

/**
 * Comments on a board, or on an element on it. A comment stays with its element when the element moves, and says so when
 * the element is gone. Its words are content: sending one to the chat only puts them, quoted, in the message box.
 */
import { useState } from 'react';
import type { Comment, Design, DesignOp } from '@/lib/codesign/types';
import { addOps, chatDraftFor, deleteOps, newComment, newCommentId, replyOps, resolveOps, targetOf } from '@/lib/codesign/panels/comments';
import { CONTROL, LABEL } from './fields';

export interface CommentsPanelProps {
  design: Design;
  boardId: string | null;
  selected: string[];
  select: (board: string, element: string | null) => void;
  apply: (ops: DesignOp[], label: string) => void;
  draft: (text: string) => void;
  now?: () => number;
}

const BUTTON = 'min-h-11 rounded-md border border-ink-700 px-3 text-sm text-ink-200 hover:bg-ink-800 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 md:min-h-9';
const LINK = 'min-h-11 rounded-md px-2 text-sm text-accent hover:bg-ink-800 focus-visible:outline-2 focus-visible:outline-accent md:min-h-9';

export function CommentsPanel({ design, boardId, selected, select, apply, draft, now = Date.now }: CommentsPanelProps) {
  const board = design.boards.find((b) => b.id === boardId) ?? design.boards[0];
  const [text, setText] = useState('');
  const [pin, setPin] = useState<'element' | 'board'>('element');
  const [across, setAcross] = useState(50);
  const [down, setDown] = useState(50);
  const [showResolved, setShowResolved] = useState(false);
  const [replyFor, setReplyFor] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  if (!board) return <section aria-label="Comments" className="p-3 text-sm text-ink-300"><p>There is no board to comment on.</p></section>;

  const onBoard = design.comments.filter((c) => c.board === board.id);
  const open = onBoard.filter((c) => !c.resolvedAt);
  const shown = onBoard.filter((c) => showResolved || !c.resolvedAt);
  const element = selected.length === 1 ? selected[0] : undefined;
  const pinTo = pin === 'element' && element ? element : undefined;

  const add = () => {
    const id = newCommentId(now(), Math.random().toString(36));
    const c = newComment({ id, board: board.id, element: pinTo, at: [across / 100, down / 100], text, now: now() });
    if (!c) return setMessage('Write the comment first.');
    apply(addOps(c), pinTo ? 'Added a comment on an element' : 'Added a comment on the board');
    setText('');
    setMessage('Comment added.');
  };

  const reply = (c: Comment) => {
    const ops = replyOps(c, replyText, now());
    if (!ops) return setMessage('Write the reply first.');
    apply(ops, 'Replied to a comment');
    setReplyFor(null);
    setReplyText('');
  };

  const togglePick = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const sendPicked = () => {
    const list = onBoard.filter((c) => picked.includes(c.id));
    if (!list.length) return setMessage('Choose one or more comments to send.');
    draft(chatDraftFor(design, list));
    setMessage(`Sent ${list.length} ${list.length === 1 ? 'comment' : 'comments'} to the message box.`);
  };

  const clampPercent = (v: string, set: (n: number) => void) => {
    const n = Number(v);
    if (Number.isFinite(n)) set(Math.min(100, Math.max(0, Math.round(n))));
  };

  return (
    <section aria-label="Comments" className="space-y-4 p-3 text-sm text-ink-100">
      <div role="status" aria-live="polite" className="text-xs text-ink-400">
        {message ?? (open.length ? `${open.length} open on ${board.name}` : `No open comments on ${board.name}.`)}
      </div>

      <form className="space-y-2 rounded-md border border-ink-800 p-2" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <label htmlFor="comment-text" className={LABEL}>New comment</label>
        <textarea id="comment-text" value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={2000} className={`${CONTROL} min-h-20 py-2`} />
        <label htmlFor="comment-pin" className={LABEL}>Pin to</label>
        <select id="comment-pin" value={pin} onChange={(e) => setPin(e.target.value as 'element' | 'board')} className={CONTROL}>
          <option value="element">{element ? 'The selected element' : 'The selected element (none selected)'}</option>
          <option value="board">The board, at a place</option>
        </select>
        {pin === 'board' || !element ? (
          <div className="grid grid-cols-2 gap-2">
            <label className={LABEL}>Across (%)
              <input type="number" min={0} max={100} value={across} onChange={(e) => clampPercent(e.target.value, setAcross)} className={CONTROL} />
            </label>
            <label className={LABEL}>Down (%)
              <input type="number" min={0} max={100} value={down} onChange={(e) => clampPercent(e.target.value, setDown)} className={CONTROL} />
            </label>
          </div>
        ) : null}
        <button type="submit" className={BUTTON}>Add comment</button>
      </form>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" aria-pressed={showResolved} onClick={() => setShowResolved((v) => !v)} className={BUTTON}>
          {showResolved ? 'Hide resolved' : 'Show resolved'}
        </button>
        <button type="button" onClick={sendPicked} disabled={!picked.length} className={BUTTON}>
          Send {picked.length || ''} to chat
        </button>
      </div>

      {shown.length === 0 ? <p className="text-ink-400">{onBoard.length ? 'Every comment here is resolved.' : 'No comments on this board yet.'}</p> : null}

      <ol aria-label="Comments on this board" className="space-y-2">
        {shown.map((c) => {
          const t = targetOf(design, c);
          const resolved = Boolean(c.resolvedAt);
          return (
            <li key={c.id} className="space-y-2 rounded-md border border-ink-800 p-2">
              <div className="flex items-start gap-2">
                <input type="checkbox" checked={picked.includes(c.id)} onChange={() => togglePick(c.id)} aria-label={`Choose the comment: ${c.text.slice(0, 40)}`} className="mt-1 h-5 w-5 shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className={`whitespace-pre-wrap break-words ${resolved ? 'text-ink-400 line-through' : 'text-ink-100'}`}>{c.text}</p>
                  <p className={`text-xs ${t.gone ? 'text-warn' : 'text-ink-400'}`}>
                    {c.by === 'agent' ? 'Codesign' : 'You'} · {new Date(c.createdAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · {t.label}
                    {t.gone ? ' (no longer on the board)' : ''}
                    {resolved ? ' · resolved' : ''}
                  </p>
                </div>
              </div>
              {c.replies.length ? (
                <ul className="ml-7 space-y-1 border-l border-ink-800 pl-2">
                  {c.replies.map((r) => (
                    <li key={r.at + r.text} className="text-xs text-ink-200">
                      <span className="text-ink-400">{r.by === 'agent' ? 'Codesign' : 'You'}: </span>{r.text}
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="ml-7 flex flex-wrap gap-1">
                {!t.gone && c.element !== undefined && board ? <button type="button" onClick={() => select(board.id, c.element!)} className={LINK}>Show on canvas</button> : null}
                <button type="button" onClick={() => setReplyFor(replyFor === c.id ? null : c.id)} aria-expanded={replyFor === c.id} className={LINK}>Reply</button>
                <button type="button" onClick={() => apply(resolveOps(c, !resolved, now()), resolved ? 'Reopened a comment' : 'Resolved a comment')} className={LINK}>
                  {resolved ? 'Reopen' : 'Resolve'}
                </button>
                <button type="button" onClick={() => draft(chatDraftFor(design, [c]))} className={LINK}>Send to chat</button>
                <button type="button" onClick={() => apply(deleteOps(c), 'Deleted a comment')} aria-label={`Delete the comment: ${c.text.slice(0, 40)}`} className={LINK}>Delete</button>
              </div>
              {replyFor === c.id ? (
                <div className="ml-7 flex gap-2">
                  <label htmlFor={`reply-${c.id}`} className="sr-only">Reply</label>
                  <input id={`reply-${c.id}`} value={replyText} onChange={(e) => setReplyText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') reply(c); }} className={CONTROL} />
                  <button type="button" onClick={() => reply(c)} className={BUTTON}>Send reply</button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
