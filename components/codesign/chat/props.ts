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
  /** The kind the person chose when the design was started, in words, such as "Web page" or "App screens". */
  kind?: string;
  /** The kind of the board open in the editor: screen, slide, document, poster, social or free. */
  boardKind?: string;
  /** True when the board open in the editor has nothing on it yet. */
  boardEmpty?: boolean;
}

export interface ChatPanelProps {
  /** The design the conversation is about. Must be a design id from the store (16 lowercase hex characters). */
  designId: string;
  /** Read each time a message is sent, so the agent sees the current selection and board, not the ones from mount. */
  scope: () => ChatScope;
  /** Called after each turn ends, whatever the outcome, so the editor can reload the design and the preview. */
  onTurnDone?: () => void;
  /**
   * Words to put in the message box, for the person to edit and send. A new `nonce` puts `text` in the box again, so the same
   * words can be offered twice ("Fix it", a comment). With `send` they go to the agent at once: the person has already pressed
   * "Start designing", and asking for Send as well would be asking twice.
   */
  draft?: { text: string; nonce: number; send?: boolean };
}
