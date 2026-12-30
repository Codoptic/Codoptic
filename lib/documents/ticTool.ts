/** Tic's wrapper around make_document. The file is returned in `files`; the channels send it through the existing rules. */
import type { TicTool, ToolOutcome } from '@/lib/tic/tool';
import { MAKE_DOCUMENT_SPEC, describeAction, runMakeDocument } from './tool';
import { readState, updateState } from '@/lib/tic/store';

export function makeDocumentTicTool(folder: string): TicTool {
  return {
    spec: MAKE_DOCUMENT_SPEC,
    describe: (input) => ({ kind: input.action === 'read' ? 'read' : 'change', target: typeof input.name === 'string' ? input.name : typeof input.path === 'string' ? input.path : undefined, preview: describeAction(input) }),
    async run(input, context): Promise<ToolOutcome> {
      const out = await runMakeDocument(input, folder);
      const made = out.files ?? [];
      // A file Tic made keeps the mark of the conversation it was made in, so reading it back does not change that conversation.
      if (made.length && out.failed !== true && input.action !== 'read') {
        await updateState(context.ticId, (state) => {
          const madeFiles = { ...(state.madeFiles ?? {}) };
          for (const file of made) madeFiles[file.path] = { private: context.private === true };
          state.madeFiles = madeFiles;
        });
      }
      if (input.action === 'read' && out.read) {
        const kept = (await readState(context.ticId)).madeFiles?.[out.read];
        // A file Tic made in a conversation that was not private keeps that mark. Any other file is the person's own: private.
        if (kept) return { text: out.text, failed: out.failed, private: kept.private, untrusted: out.untrusted };
      }
      return { text: out.text, failed: out.failed, files: out.files, private: out.private, untrusted: out.untrusted };
    },
  };
}
