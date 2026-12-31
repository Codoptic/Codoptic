/** Tic's wrapper around make_document. The file is returned in `files`; the channels send it through the existing rules. */
import type { TicTool, ToolOutcome } from '@/lib/tic/tool';
import { MAKE_DOCUMENT_SPEC, describeAction, drawAllPages, runMakeDocument, type Drafts } from './tool';
import { readState, updateState } from '@/lib/tic/store';
import { existsSync } from 'node:fs';

/** The most made files the record keeps. Older ones are dropped; a dropped file reads back as the person's own. */
const MADE_FILES_MAX = 500;

/** The files each turn has made, so a document sent again takes the place of its draft. A turn is known by its stop signal. */
const DRAFTS = new WeakMap<AbortSignal, Drafts>();
function draftsOf(signal: AbortSignal | undefined): Drafts | undefined {
  if (!signal) return undefined;
  const kept = DRAFTS.get(signal) ?? new Map();
  DRAFTS.set(signal, kept);
  return kept;
}

export function makeDocumentTicTool(folder: string): TicTool {
  return {
    spec: MAKE_DOCUMENT_SPEC,
    describe: (input) => ({ kind: input.action === 'read' ? 'read' : 'change', target: typeof input.name === 'string' ? input.name : typeof input.path === 'string' ? input.path : undefined, preview: describeAction(input) }),
    async run(input, context): Promise<ToolOutcome> {
      const out = await runMakeDocument(input, folder, drawAllPages, draftsOf(context.signal));
      const made = out.files ?? [];
      // A file Tic made keeps the mark of the conversation it was made in, so reading it back does not change that conversation.
      if (made.length && out.failed !== true && input.action !== 'read') {
        await updateState(context.ticId, (state) => {
          // Entries whose file is gone are dropped, and the newest MADE_FILES_MAX are kept, so the record never grows for ever.
          const kept = new Map(Object.entries(state.madeFiles ?? {}).filter(([file]) => existsSync(file)));
          for (const file of made) {
            kept.delete(file.path);
            kept.set(file.path, { private: context.private === true });
          }
          state.madeFiles = Object.fromEntries([...kept].slice(-MADE_FILES_MAX));
        });
      }
      if (input.action === 'read' && out.read) {
        const kept = (await readState(context.ticId)).madeFiles?.[out.read];
        // A file Tic made in a conversation that was not private keeps that mark. Any other file is the person's own: private.
        if (kept) return { text: out.text, failed: out.failed, private: kept.private, untrusted: out.untrusted };
      }
      return { text: out.text, failed: out.failed, files: out.files, sendWhenDone: true, private: out.private, untrusted: out.untrusted };
    },
  };
}
