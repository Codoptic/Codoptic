/** Tic's wrapper around make_document. The file is returned in `files`; the channels send it through the existing rules. */
import type { TicTool, ToolOutcome } from '@/lib/tic/tool';
import { MAKE_DOCUMENT_SPEC, describeAction, drawAllPages, runMakeDocument, type Drafts } from './tool';
import { madeFileMark, markMadeFile } from '@/lib/tic/store';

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
      const out = await runMakeDocument(input, folder, drawAllPages, draftsOf(context.signal), { ...(context.given ? { given: context.given } : {}), ...(context.ask ? { ask: context.ask } : {}), signal: context.signal });
      const made = out.files ?? [];
      // A file Tic made, or edited, keeps the mark of the conversation it was made in (store.ts: markMadeFile).
      if (made.length && out.failed !== true && input.action !== 'read') {
        for (const file of made) await markMadeFile(context.ticId, file.path, { private: context.private === true });
      }
      if (input.action === 'read' && out.read) {
        // A file Tic made, unchanged since, keeps its mark. Any other file is the person's own: as before, private.
        const mark = await madeFileMark(context.ticId, out.read);
        if (mark) return { text: out.text, failed: out.failed, private: mark.private, untrusted: out.untrusted };
      }
      return { text: out.text, failed: out.failed, files: out.files, sendWhenDone: true, private: out.private, untrusted: out.untrusted, ...(out.unsourced ? { unsourced: out.unsourced } : {}) };
    },
  };
}
