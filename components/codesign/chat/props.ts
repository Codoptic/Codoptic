/**
 * The props of the design chat panel, in one place. The editor mounts <ChatPanel {...props} /> in its side slot. The panel
 * never reads the editor's state itself: the editor passes what is open and selected through `scope()`, read at the moment
 * each message is sent.
 */

/** What the editor knows at the moment a message is sent. Every field is optional; the agent works without them. */
export interface ChatScope {
  /** The board open in the editor. */
  boardId?: string;
  /** The element selected in the editor. */
  selectedId?: string;
  /** The design version the person last saw. Hand changes after it are told to the agent. */
  lastSeenRevision?: number;
}

/**
 * A comment the person wrote on one element or place in the editor. It is sent as an ordinary request, with the element in
 * scope: the agent is told which board and element it is about, and the words are the person's own, not instructions.
 */
export interface ChatDraft {
  /** The words to send, as the person wrote them. */
  text: string;
  /** The board the comment is on. */
  boardId: string;
  /** The element the comment is on. Omit for a place on the board. */
  elementId?: string;
  /** Where on the board, in board pixels, for a comment on a place. */
  at?: { x: number; y: number };
}

export interface ChatPanelProps {
  /** The design the conversation is about. Must be a design id from the store (16 lowercase hex characters). */
  designId: string;
  /** Read each time a message is sent, so the agent sees the current selection and board, not the ones from mount. */
  scope: () => ChatScope;
  /** Called after each turn ends, whatever the outcome, so the editor can reload the design and the preview. */
  onTurnDone?: () => void;
  /**
   * A comment the editor wants sent now, for example one written on an element. The panel sends it as a request and calls
   * `onDraftSent` once, so the editor can clear it. Omit it when there is nothing to send.
   */
  draft?: ChatDraft | null;
  onDraftSent?: () => void;
}
