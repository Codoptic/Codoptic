/** Tic's wrapper around make_document. The file is returned in `files`; the channels send it through the existing rules. */
import type { TicTool, ToolOutcome } from '@/lib/tic/tool';
import { MAKE_DOCUMENT_SPEC, describeAction, runMakeDocument } from './tool';

export function makeDocumentTicTool(folder: string): TicTool {
  return {
    spec: MAKE_DOCUMENT_SPEC,
    describe: (input) => ({ kind: 'change', target: typeof input.name === 'string' ? input.name : undefined, preview: describeAction(input) }),
    async run(input): Promise<ToolOutcome> {
      const out = await runMakeDocument(input, folder);
      return { text: out.text, failed: out.failed, files: out.files };
    },
  };
}
