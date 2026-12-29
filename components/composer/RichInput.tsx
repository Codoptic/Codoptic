'use client';

/**
 * The message box of Code and Tic: what is typed is formatted in place (code blocks, quotes, lists, bold, inline code),
 * file mentions are chips, and `/` commands and tool-server references are marked. What leaves it is Markdown.
 * Enter sends and Shift+Enter starts a line; inside a code block Enter starts a line and ⌘/Ctrl+Enter sends.
 */

import { Extension, Node, markInputRule, type Editor } from '@tiptap/core';
import { Bold, starInputRegex as boldStars } from '@tiptap/extension-bold';
import { Italic, starInputRegex as italicStar } from '@tiptap/extension-italic';
import type { Node as PMNode, Schema } from '@tiptap/pm/model';
import { Fragment, Slice } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { createMentionChipNode } from '@/components/code-space/mentions/MentionChip';
import { MermaidDiagram } from '@/components/markdown/Mermaid';
import { slashToken } from '@/lib/code-space/client/slashPicker';
import type { MentionEntryType, SelectedMention } from '@/lib/code-space/mentions/types';
import { docToMarkdown, markdownToBlocks, markdownToDoc, mentionMarkdown, type DocNode } from './markdownDoc';

export interface RichInputHandle {
  focus: () => void;
  /** Puts `/name ` where the slash was typed, or at the caret. */
  insertCommand: (name: string) => void;
  /** Puts words at the caret, with a space on either side where one is missing. */
  insertText: (text: string) => void;
}

export interface RichInputProps {
  /** The message as Markdown. Set to '' to clear it from outside. */
  value: string;
  onChange: (value: string, mentions: SelectedMention[]) => void;
  onSubmit: (value: string, mentions: SelectedMention[], options: { now: boolean }) => void;
  /** First refusal of a key, for a list that is open above the box. */
  onKeyDown?: (event: KeyboardEvent) => boolean;
  /** Files pasted into the box. Dropped files belong to the place around it. */
  onFiles?: (files: File[]) => void;
  /** The caret moved or the words changed. */
  onCaret?: (editor: Editor) => void;
  onBlur?: (next: globalThis.Node | null) => void;
  onEditor?: (editor: Editor | null) => void;
  /** False where Return should start a line, as on a phone's keyboard. */
  sendOnEnter?: () => boolean;
  disabled?: boolean;
  placeholder?: string;
  label: string;
  testId?: string;
  enterKeyHint?: 'send' | 'enter';
  /** Names marked as commands when typed after a `/`. */
  commandNames?: ReadonlyArray<string>;
  /** Tool servers whose `@server:uri` references are marked. */
  serverNames?: ReadonlyArray<string>;
  className?: string;
  ref?: Ref<RichInputHandle>;
}

// Only asterisks format while typing. The underscore rules would turn `__init__` or `_private_` into marks and change the words sent.
const StarBold = Bold.extend({
  addInputRules() {
    return [markInputRule({ find: boldStars, type: this.type })];
  },
  addPasteRules: () => [],
});
const StarItalic = Italic.extend({
  addInputRules() {
    return [markInputRule({ find: italicStar, type: this.type })];
  },
  addPasteRules: () => [],
});

const MENTION_ATTRS = ['type', 'path', 'basename', 'displayName', 'label'] as const;

const Mention = Node.create({
  name: 'mention',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes() {
    return Object.fromEntries(MENTION_ATTRS.map((name) => [name, { default: '', rendered: false }]));
  },
  parseHTML() {
    return [{
      tag: 'span[data-mention-chip]',
      getAttrs: (el) => ({
        type: el.getAttribute('data-mention-type'),
        path: el.getAttribute('data-mention-path'),
        basename: el.getAttribute('data-mention-name'),
        displayName: el.getAttribute('data-mention-display-name'),
        label: el.textContent,
      }),
    }];
  },
  renderHTML({ node }) {
    return createMentionChipNode(document, mentionOf(node.attrs, 0));
  },
  renderText({ node }) {
    return mentionMarkdown(node.attrs);
  },
});

function mentionOf(attrs: Record<string, unknown>, index: number): SelectedMention {
  return {
    id: `mention:${index}:${String(attrs.path)}`,
    type: (attrs.type || 'file') as MentionEntryType,
    basename: String(attrs.basename),
    displayName: String(attrs.displayName),
    relativePath: String(attrs.path),
  };
}

export const mentionContent = (mention: SelectedMention): DocNode => ({
  type: 'mention',
  attrs: {
    type: mention.type,
    path: mention.relativePath,
    basename: mention.basename,
    displayName: mention.displayName,
    label: mention.type === 'folder' ? mention.displayName || `${mention.basename}/` : mention.displayName || mention.basename,
  },
});

interface Known { commands: ReadonlySet<string>; servers: ReadonlySet<string> }
const marksKey = new PluginKey<Known>('codoptic-references');
const COMMAND = /(?<=^|\s)\/([a-z][a-z0-9-]*(?::[a-z][a-z0-9-]*)?)(?=$|[\s.,;:!?)])/g;
const TOOL = /(?<=^|\s)(?:mcp__[\w-]+__[\w-]+|@([\w.-]+):[^\s,;]+)/g;

/** Colours the references in the text without changing it, so typing, copying and undo work on plain words. */
function referenceMarks(doc: PMNode, known: Known): DecorationSet {
  const marks: Decoration[] = [];
  doc.descendants((node, position, parent) => {
    if (!node.isText || parent?.type.name === 'codeBlock' || node.marks.some((mark) => mark.type.name === 'code')) return;
    const add = (at: number, length: number, kind: 'command' | 'tool') => marks.push(Decoration.inline(position + at, position + at + length, { class: `ref-token ref-token--${kind}` }));
    for (const match of node.text!.matchAll(COMMAND)) if (known.commands.has(match[1]!) || match[1]!.includes(':')) add(match.index, match[0].length, 'command');
    for (const match of node.text!.matchAll(TOOL)) if (!match[1] || known.servers.has(match[1])) add(match.index, match[0].length, 'tool');
  });
  return DecorationSet.create(doc, marks);
}

/** The names to mark are kept in the editor's own state and replaced when they change. */
const References = Extension.create({
  name: 'references',
  addProseMirrorPlugins() {
    return [new Plugin<Known>({
      key: marksKey,
      state: {
        init: () => ({ commands: new Set<string>(), servers: new Set<string>() }),
        apply: (transaction, known) => (transaction.getMeta(marksKey) as Known | undefined) ?? known,
      },
      props: { decorations: (state) => referenceMarks(state.doc, marksKey.getState(state)!) },
    })];
  },
});

const read = (editor: Editor): { text: string; mentions: SelectedMention[] } => {
  const mentions: SelectedMention[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'mention') mentions.push(mentionOf(node.attrs, mentions.length));
  });
  return { text: docToMarkdown(editor.getJSON() as DocNode), mentions };
};

/** The words before and after the selection, with chips written out. */
function around(editor: Editor): { before: string; after: string } {
  const { doc, selection } = editor.state;
  const words = (from: number, to: number) => doc.textBetween(from, to, '\n', (leaf) => mentionMarkdown(leaf.attrs));
  return { before: words(0, selection.from), after: words(selection.to, doc.content.size) };
}

function pasteSlice(schema: Schema, text: string): Slice {
  const nodes = markdownToBlocks(text).map((block) => schema.nodeFromJSON(block));
  const open = (node: PMNode | undefined) => (node?.type.name === 'paragraph' ? 1 : 0);
  return new Slice(Fragment.from(nodes), open(nodes[0]), open(nodes.at(-1)));
}

const diagramsIn = (editor: Editor): string[] => {
  const found: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'codeBlock' && node.attrs.language === 'mermaid' && node.textContent.trim()) found.push(node.textContent);
  });
  return found;
};

export function RichInput(props: RichInputProps) {
  const { value, disabled = false, placeholder = '', label, ref } = props;
  // The editor is made once; its handlers read what is current from here.
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  const sent = useRef(value);
  const [diagrams, setDiagrams] = useState<string[]>([]);

  const editor = useEditor({
    immediatelyRender: false,
    content: markdownToDoc(value),
    editable: !disabled,
    extensions: [
      StarterKit.configure({ hardBreak: false, link: false, underline: false, horizontalRule: false, dropcursor: false, bold: false, italic: false }),
      StarBold,
      StarItalic,
      Mention,
      References,
    ],
    editorProps: {
      clipboardTextSerializer: (slice) => {
        const nodes = slice.content.toJSON() as DocNode[];
        const inline = nodes.length > 0 && ['text', 'mention'].includes(nodes[0]!.type);
        return docToMarkdown({ type: 'doc', content: inline ? [{ type: 'paragraph', content: nodes }] : nodes });
      },
      handleKeyDown: (view, event) => keyDown(view, event),
      handlePaste: (view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []);
        if (files.length && latest.current.onFiles) {
          latest.current.onFiles(files);
          return true;
        }
        const text = event.clipboardData?.getData('text/plain');
        if (!text) return true;
        if (view.state.selection.$from.parent.type.name === 'codeBlock') view.dispatch(view.state.tr.insertText(text.replace(/\r\n?/g, '\n')).scrollIntoView());
        else view.dispatch(view.state.tr.replaceSelection(pasteSlice(view.state.schema, text)).scrollIntoView());
        return true;
      },
      // A dropped file is for the place around the box; the editor would otherwise write its name into the message.
      handleDrop: (_view, event) => Boolean(event.dataTransfer?.files.length),
      handleDOMEvents: {
        blur: (_view, event) => {
          latest.current.onBlur?.(event.relatedTarget as globalThis.Node | null);
          return false;
        },
      },
    },
    onCreate: ({ editor: made }) => setDiagrams(diagramsIn(made)),
    onUpdate: ({ editor: now }) => {
      const { text, mentions } = read(now);
      sent.current = text;
      setDiagrams(diagramsIn(now));
      latest.current.onChange(text, mentions);
      latest.current.onCaret?.(now);
    },
    onSelectionUpdate: ({ editor: now }) => latest.current.onCaret?.(now),
    onFocus: ({ editor: now }) => latest.current.onCaret?.(now),
  });

  function submit(now: boolean) {
    if (!editor) return;
    const { text, mentions } = read(editor);
    // With only files attached the words are empty; the owner decides whether that can be sent.
    latest.current.onSubmit(text, mentions, { now });
  }

  /** Shift+Enter: the next line, the next list item, or out of an empty quote or item. */
  function nextLine() {
    if (!editor) return;
    const { $from } = editor.state.selection;
    const inside = (name: string) => Array.from({ length: $from.depth }, (_, depth) => $from.node(depth + 1).type.name).includes(name);
    const empty = $from.parent.content.size === 0;
    if (inside('listItem')) return void (empty ? editor.commands.liftListItem('listItem') : editor.commands.splitListItem('listItem'));
    if (inside('blockquote') && empty) return void editor.commands.lift('blockquote');
    editor.commands.splitBlock();
  }

  function keyDown(view: EditorView, event: KeyboardEvent): boolean {
    if (latest.current.onKeyDown?.(event)) return true;
    if (event.key !== 'Enter' || event.isComposing || !editor) return false;
    const { $from } = view.state.selection;
    const inCode = $from.parent.type.name === 'codeBlock';
    if (event.metaKey || event.ctrlKey) {
      submit(true);
      return true;
    }
    if (inCode) {
      // Enter is the code block's own (a new line, and out of the block after two empty ones).
      if (event.shiftKey) view.dispatch(view.state.tr.insertText('\n').scrollIntoView());
      return event.shiftKey;
    }
    const fence = $from.parent.type.name === 'paragraph' && !event.shiftKey ? /^```([\w+#.-]*)$/.exec($from.parent.textContent) : null;
    if (fence) {
      editor.chain().deleteRange({ from: $from.start(), to: $from.end() }).setNode('codeBlock', { language: fence[1] || null }).run();
      return true;
    }
    if (event.shiftKey || latest.current.sendOnEnter?.() === false) nextLine();
    else submit(false);
    return true;
  }

  useImperativeHandle(
    ref,
    () => ({
      focus: () => void editor?.commands.focus(),
      insertCommand: (name) => {
        if (!editor) return;
        const { before, after } = around(editor);
        const typed = slashToken(before);
        const gap = !typed && before && !/\s$/.test(before) ? ' ' : '';
        const { from, to } = editor.state.selection;
        editor.view.dispatch(editor.state.tr.insertText(`${gap}/${name}${/^\s/.test(after) ? '' : ' '}`, typed ? from - typed.query.length - 1 : from, to));
        editor.commands.focus();
      },
      insertText: (text) => {
        if (!editor) return;
        const { before, after } = around(editor);
        const words = `${before && !/\s$/.test(before) ? ' ' : ''}${/^\s*\p{Ll}/u.test(after) ? text.replace(/\.$/, '') : text}${after && !/^\s/.test(after) ? ' ' : ''}`;
        editor.view.dispatch(editor.state.tr.insertText(words));
        editor.commands.focus();
      },
    }),
    [editor],
  );

  // A value set from outside: emptied after sending, or a message put back to edit.
  const before = useRef(value);
  useLayoutEffect(() => {
    const previous = before.current;
    before.current = value;
    if (!editor || value === sent.current) return;
    if (value === '' && previous === '') return;
    sent.current = value;
    // Not a step to undo: ⌘Z must not bring back another conversation's draft or a message already sent.
    editor.chain().setMeta('addToHistory', false).setContent(markdownToDoc(value), { emitUpdate: false }).run();
    editor.commands.setTextSelection(editor.state.doc.content.size);
    setDiagrams(diagramsIn(editor));
  }, [value, editor]);

  const { onEditor } = props;
  useEffect(() => {
    onEditor?.(editor);
  }, [editor, onEditor]);

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!disabled, false);
  }, [editor, disabled]);

  // The names to mark can arrive after the words.
  const commands = (props.commandNames ?? []).join(' ');
  const servers = (props.serverNames ?? []).join(' ');
  useEffect(() => {
    if (editor) editor.view.dispatch(editor.state.tr.setMeta(marksKey, { commands: new Set(commands.split(' ')), servers: new Set(servers.split(' ')) }));
  }, [editor, commands, servers]);

  const empty = value === '';
  useEffect(() => {
    if (!editor) return;
    const box = editor.view.dom;
    const attributes: Record<string, string | null> = {
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-label': label,
      'aria-disabled': disabled ? 'true' : null,
      'data-placeholder': placeholder,
      'data-empty': empty && editor.isEmpty ? 'true' : null,
      'data-testid': props.testId ?? null,
      enterkeyhint: props.enterKeyHint ?? null,
    };
    for (const [name, set] of Object.entries(attributes)) {
      if (set === null) box.removeAttribute(name);
      else box.setAttribute(name, set);
    }
  });

  return (
    <>
      <EditorContent editor={editor} className={`rich-input ${props.className ?? ''}`} />
      {diagrams.length > 0 && (
        <div aria-label="Diagram preview" className="max-h-64 overflow-auto">
          {diagrams.map((source, index) => <MermaidDiagram key={index} source={source} settleMs={400} />)}
        </div>
      )}
    </>
  );
}
