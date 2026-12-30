/** Tic's wrapper around make_document. The file is returned in `files`; the channels send it through the existing rules. */
import type { TicTool, ToolOutcome } from '@/lib/tic/tool';
import { MAKE_DOCUMENT_SPEC, describeAction, runMakeDocument } from './tool';
import { madeFileMark, markMadeFile } from '@/lib/tic/store';

export function makeDocumentTicTool(folder: string): TicTool {
  return {
    spec: MAKE_DOCUMENT_SPEC,
    describe: (input) => ({ kind: input.action === 'read' ? 'read' : 'change', target: typeof input.name === 'string' ? input.name : typeof input.path === 'string' ? input.path : undefined, preview: describeAction(input) }),
    async run(input, context): Promise<ToolOutcome> {
      const out = await runMakeDocument(input, folder);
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
      return { text: out.text, failed: out.failed, files: out.files, private: out.private, untrusted: out.untrusted };
    },
  };
}
