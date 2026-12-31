/**
 * get_file: one file from the internet into Tic's download folder. It is a reach, so the same address judgement as opening a
 * page applies (the person's own address, or one a search listed, is free; a conversation with private or outside words asks).
 */
import path from 'node:path';
import type { ToolSpec } from '@/lib/agent/providers/types';
import { markMadeFile } from '../store';
import { downloadFile, type DownloadDeps } from '../download/getFile';
import { object, text, type TicTool, type ToolAction, type ToolContext, type ToolOutcome } from '../tool';
import { ticFilesFolder } from './work';

export type DownloadToolDeps = DownloadDeps & { folder?: string };

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return 'the internet';
  }
};

export function downloadTools(deps: DownloadToolDeps = {}): TicTool[] {
  const folder = ticFilesFolder(deps.folder);
  const spec: ToolSpec = {
    name: 'get_file',
    description: "Download one file from the internet into Tic's downloads folder. Give the web address exactly as the page or search gave it, and a file name such as report.pdf. The file is kept, never opened or run. Up to 2 GB.",
    inputSchema: object({ url: { type: 'string', description: 'The web address of the file.' }, name: { type: 'string', description: 'The file name to keep it under, such as report.pdf.' } }, ['url', 'name']),
  };
  return [{
    spec,
    describe: (input): ToolAction => ({
      kind: 'reach',
      target: text(input.url, 2_000),
      preview: `Download ${text(input.name, 120) || 'a file'} from ${hostOf(text(input.url, 2_000))} into your Tic folder. It is kept, not opened.`,
    }),
    async run(input, context: ToolContext): Promise<ToolOutcome> {
      const outcome = await downloadFile({ url: text(input.url, 2_000), name: text(input.name, 200), root: folder, signal: context.signal }, deps);
      if (!outcome.ok) return { text: outcome.why, failed: true };
      // Downloaded from the internet: its words are outside words, whatever the conversation was.
      if (context.ticId) await markMadeFile(context.ticId, path.join(folder, outcome.file), { private: false, outside: true, goal: context.goal });
      const mb = (outcome.bytes / (1024 * 1024)).toFixed(1);
      return {
        text: `Downloaded ${outcome.file} (${mb} MB, ${outcome.type}).${outcome.resumed ? ' It picked up where the last try stopped.' : ''}`,
        untrusted: true,
      };
    },
  }];
}
