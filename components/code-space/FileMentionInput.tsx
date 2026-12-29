'use client';

// The agent's composer: the shared rich message box (components/composer/RichInput) with `@` mentions on top. A picked
// file is a chip that shows its name and keeps the whole project path, which is what the message carries.

import React, {
  useCallback,
  useId,
  useMemo,
  useRef,
  useImperativeHandle,
  useState,
  type Ref,
} from 'react';
import type { Editor } from '@tiptap/core';
import { RichInput, mentionContent, type RichInputHandle } from '@/components/composer/RichInput';
import type { FileMentionIndex } from '@/lib/code-space/mentions/index';
import { queryMentionSuggestions } from '@/lib/code-space/mentions/query';
import type { MentionSuggestion, SelectedMention } from '@/lib/code-space/mentions/types';
import type { MentionIndexStatus } from '@/lib/code-space/mentions/useMentionIndex';
import { diagramsForProject, suggestSavedDiagrams } from '@/lib/code-space/mentions/diagramMentions';
import { readSavedDiagramRefs } from '@/lib/code-space/mentions/savedDiagrams';
import { serverResourceToken, suggestServerResources, type ServerResourceRef } from '@/lib/code-space/mentions/serverResourceMentions';
import { MentionSuggestor } from './mentions/MentionSuggestor';
import { slashToken } from '@/lib/code-space/client/slashPicker';
import { mentionMarkdown } from '@/components/composer/markdownDoc';

const MAX_SUGGESTIONS = 10;
const TOKEN_CHAR_RE = /[A-Za-z0-9_./\-]/;
// Hard delimiters per spec: space/newline/tab/comma/semicolon/closing brackets/quotes/backtick.
const BOUNDARY_BEFORE_RE = /[\s,;()[\]{}'"`]/;
/** Stands for a chip in the text around the caret: a name may start right after one. */
const CHIP = '\u0001';

export interface FileMentionInputProps {
  /** Plain-text view of the composer. Reset to '' to clear externally (e.g. after submit). */
  value: string;
  /** Structured mentions parallel to `value`. */
  mentions?: SelectedMention[];
  onChange: (value: string, mentions: SelectedMention[]) => void;
  /** `options.now` is true for Ctrl+Enter or Cmd+Enter: a message typed during a run that should reach the agent now. */
  onSubmit: (value: string, mentions: SelectedMention[], options?: { now?: boolean }) => void;
  mentionIndex: FileMentionIndex;
  indexStatus?: MentionIndexStatus;
  indexError?: string;
  openFiles?: ReadonlyArray<string>;
  recentFiles?: ReadonlyArray<string>;
  currentEditorFilePath?: string;
  /** The project's root. Its saved diagrams are offered in the `@` list. */
  projectRoot?: string;
  /** Resources of approved tool servers, offered in the `@` list. Picking one puts its `@server:uri` token in the message. */
  serverResources?: ReadonlyArray<ServerResourceRef>;
  disabled?: boolean;
  placeholder?: string;
  /** Files pasted into the box. Dropped files belong to the panel around it. */
  onFiles?: (files: File[]) => void;
  /** The command name being typed at the caret, or null. Called when it changes. */
  onSlash?: (token: { query: string; leading: boolean } | null) => void;
  /** Names that are shown as commands in the text. */
  commandNames?: ReadonlyArray<string>;
  ref?: Ref<MessageBox>;
}

/** What the composer's other controls may do to the text. */
export type MessageBox = Pick<RichInputHandle, 'insertCommand' | 'insertText'>;

interface ActiveToken {
  rawToken: string;
  from: number;
  to: number;
}

// The `@token` that ends at the caret, or null. The character before `@` must be a delimiter, a chip or nothing, so an
// address like `test@example.com` does not open the list. Nothing is offered inside code.
function detectActiveToken(editor: Editor): ActiveToken | null {
  const { $from, empty, from } = editor.state.selection;
  if (!empty || $from.parent.type.name === 'codeBlock') return null;
  const text = $from.parent.textBetween(0, $from.parentOffset, undefined, CHIP);
  let at = text.length - 1;
  while (at >= 0 && text[at] !== '@' && TOKEN_CHAR_RE.test(text[at]!)) at--;
  if (at < 0 || text[at] !== '@') return null;
  const before = text[at - 1];
  if (before !== undefined && before !== CHIP && !BOUNDARY_BEFORE_RE.test(before)) return null;
  const rawToken = text.slice(at + 1);
  return { rawToken, from: from - rawToken.length - 1, to: from };
}

/** The person types on glass: no mouse or trackpad is attached. */
export const touchKeyboard = () => typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)').matches ?? false);

export function FileMentionInput({
  value,
  mentions: _externalMentions,
  onChange,
  onSubmit,
  mentionIndex,
  indexStatus = 'ready',
  indexError,
  openFiles,
  recentFiles,
  currentEditorFilePath,
  projectRoot,
  serverResources,
  disabled = false,
  placeholder = 'Describe a task...',
  onFiles,
  onSlash,
  commandNames,
  ref,
}: FileMentionInputProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<RichInputHandle>(null);
  const editorRef = useRef<Editor | null>(null);
  const listboxId = useId();

  const [activeToken, setActiveToken] = useState<ActiveToken | null>(null);
  const [suggestions, setSuggestions] = useState<MentionSuggestion[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
  const [containerRect, setContainerRect] = useState<DOMRect | null>(null);
  const slashRef = useRef('');
  const tokenKey = useRef('');

  const close = useCallback(() => {
    tokenKey.current = '';
    setActiveToken(null);
    setSuggestions([]);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      insertCommand: (name) => boxRef.current?.insertCommand(name),
      insertText: (text) => boxRef.current?.insertText(text),
    }),
    [],
  );

  const refreshSlash = useCallback(
    (editor: Editor) => {
      const { doc, selection } = editor.state;
      const inCode = selection.$from.parent.type.name === 'codeBlock';
      const token = selection.empty && !inCode ? slashToken(doc.textBetween(0, selection.from, '\n', (leaf) => mentionMarkdown(leaf.attrs))) : null;
      const key = JSON.stringify(token);
      if (key === slashRef.current) return;
      slashRef.current = key;
      onSlash?.(token);
    },
    [onSlash],
  );

  // Recompute the suggestor for the current caret and token.
  const refresh = useCallback(
    (editor: Editor) => {
      editorRef.current = editor;
      refreshSlash(editor);
      const detected = detectActiveToken(editor);
      if (!detected) return close();
      setActiveToken(detected);
      // Saved diagrams of this project get a few slots; files keep the rest.
      const diagrams = projectRoot ? suggestSavedDiagrams(diagramsForProject(readSavedDiagramRefs(), projectRoot), detected.rawToken) : [];
      const resources = suggestServerResources(serverResources ?? [], detected.rawToken);
      const files = queryMentionSuggestions(mentionIndex, {
        rawToken: detected.rawToken,
        openFiles: openFiles ?? [],
        recentFiles: recentFiles ?? [],
        currentEditorFilePath,
        maxResults: MAX_SUGGESTIONS - diagrams.length - resources.length,
      });
      setSuggestions([...files, ...diagrams, ...resources]);
      // The highlight stays where the arrows put it while the same word is being typed.
      const key = `${detected.from}:${detected.rawToken}`;
      if (key !== tokenKey.current) setActiveIndex(0);
      tokenKey.current = key;
      try {
        const at = editor.view.coordsAtPos(detected.from);
        setAnchorRect(new DOMRect(at.left, at.top, 0, at.bottom - at.top));
      } catch {
        setAnchorRect(null);
      }
      if (containerRef.current) setContainerRect(containerRef.current.getBoundingClientRect());
    },
    [close, refreshSlash, mentionIndex, openFiles, recentFiles, currentEditorFilePath, projectRoot, serverResources],
  );

  const insertMention = useCallback(
    (suggestion: MentionSuggestion) => {
      const editor = editorRef.current;
      if (!editor || !activeToken) return;
      const range = { from: activeToken.from, to: activeToken.to };
      close();
      // A resource is named by its token, which the run expands from its server: no chip, so the text sent is the text shown.
      const content = suggestion.type === 'resource'
        ? [{ type: 'text', text: `${serverResourceToken(suggestion)} ` }]
        : [
            mentionContent({ id: suggestion.id, type: suggestion.type, basename: suggestion.basename, displayName: suggestion.displayName, relativePath: suggestion.relativePath }),
            { type: 'text', text: ' ' },
          ];
      editor.chain().focus().insertContentAt(range, content).run();
    },
    [activeToken, close],
  );

  const onKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (disabled) return true;
      if (activeToken === null || suggestions.length === 0) return false;
      if (event.key === 'ArrowDown') setActiveIndex((i) => (i + 1) % suggestions.length);
      else if (event.key === 'ArrowUp') setActiveIndex((i) => (i - 1 + suggestions.length) % suggestions.length);
      else if (event.key === 'Enter' || event.key === 'Tab') {
        const choice = suggestions[activeIndex];
        if (choice) insertMention(choice);
      } else if (event.key === 'Escape') close();
      else return false;
      event.preventDefault();
      return true;
    },
    [activeIndex, activeToken, close, disabled, insertMention, suggestions],
  );

  const onBlur = useCallback(
    (next: Node | null) => {
      // Only collapse when focus leaves the composer's container entirely.
      if (next && containerRef.current?.contains(next)) return;
      close();
      // Leaving the box also closes the slash picker, so it cannot keep keys after focus has gone.
      slashRef.current = '';
      onSlash?.(null);
    },
    [close, onSlash],
  );

  const servers = useMemo(() => [...new Set((serverResources ?? []).map((resource) => resource.server))], [serverResources]);
  const expanded = activeToken !== null && suggestions.length > 0;

  return (
    <div ref={containerRef} className="relative min-w-0 flex-1">
      {expanded && (
        <MentionSuggestor
          suggestions={suggestions}
          activeIndex={activeIndex}
          status={indexStatus}
          error={indexError}
          anchorRect={anchorRect}
          containerRect={containerRect}
          onSelect={insertMention}
          onHighlight={setActiveIndex}
          listboxId={listboxId}
        />
      )}
      <RichInput
        ref={boxRef}
        value={value}
        onChange={onChange}
        onSubmit={(text, mentions, options) => {
          if (text.trim()) onSubmit(text, mentions, options);
        }}
        onKeyDown={onKeyDown}
        onFiles={onFiles}
        onCaret={refresh}
        onBlur={onBlur}
        // A phone's keyboard has no Shift+Enter, so there Return starts a new line and the Send button sends.
        sendOnEnter={() => !touchKeyboard()}
        disabled={disabled}
        placeholder={placeholder}
        label={placeholder}
        testId="mention-editor"
        commandNames={commandNames}
        serverNames={servers}
        className="mention-editor max-h-52 min-h-[44px] w-full overflow-y-auto rounded-lg bg-transparent px-1 py-1.5 font-sans text-[13px] font-normal leading-5 tracking-normal text-ink-100"
      />
    </div>
  );
}
