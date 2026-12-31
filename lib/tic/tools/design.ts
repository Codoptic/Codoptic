/**
 * Tic's design tool: `design_make`. Makes a design from a brief, or changes an existing one, through the Codesign agent. It
 * saves a picture of one board in Tic's folder, a PDF when the design has several boards, and gives the link to open it.
 * A private or incognito chat uses the local model on this Mac; it is refused only when no local model is running.
 */
import { boardIdsInOrder } from '@/lib/codesign/order';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ToolSpec } from '@/lib/agent/providers/types';
import { localSession } from '@/lib/tic/model';
import { runAgentTurn as realTurn, type TurnInput, type TurnOutcome } from '@/lib/codesign/agent/run';
import type { AgentEvent } from '@/lib/codesign/agent/loop';
import { exportBoardImage } from '@/lib/codesign/export/raster';
import { exportPdf } from '@/lib/codesign/export/pdf';
import { openBrowser, closeBrowser } from '@/lib/codesign/look/draw';
import { createDesign, DESIGN_ID, readDesign } from '@/lib/codesign/store';
import type { TicFile } from '../types';
import { ticFilesFolder } from './work';
import { object, text, type TicTool, type ToolAction, type ToolOutcome } from '../tool';

const spec: ToolSpec = {
  name: 'design_make',
  description:
    'Make a design (slides, a page, a phone flow, a poster, a social picture or a report) from a brief, or change one that exists. It checks the design, saves a picture of one board in your Tic folder (and a PDF when there are several boards), and gives the link to open it in Codesign.',
  inputSchema: object({
    brief: { type: 'string', description: 'What the design is for, who it is for and what it must say. Real facts only; unknown facts stay as [PLACEHOLDER].' },
    design: { type: 'string', description: 'Optional: the id of a design to change instead of making a new one.' },
    board: { type: 'string', description: 'Optional: the id of the board to picture. The first board is used when omitted.' },
  }, ['brief']),
};

export interface DesignToolDeps {
  folder?: string;
  /** Replaces the Codesign turn, so tests run without a model. */
  turn?: (designId: string, input: TurnInput, emit: (e: AgentEvent) => void, signal?: AbortSignal) => Promise<TurnOutcome>;
  /** The local model on this Mac for a private chat, or null when none is running. */
  localModel?: () => Promise<{ endpoint: string; model: string } | null>;
  /** Where the design's link points. The Codesign page is mounted by the editor. */
  linkBase?: string;
}

const fail = (message: string): ToolOutcome => ({ text: message, failed: true });

const defaultLocal = async () => {
  const session = await localSession({});
  return session ? { endpoint: session.endpoint ?? '', model: session.model ?? '' } : null;
};

export function designTools(deps: DesignToolDeps = {}): TicTool[] {
  const turn = deps.turn ?? realTurn;
  const linkBase = deps.linkBase ?? '/codesign';
  const localModel = deps.localModel ?? defaultLocal;

  return [{
    spec,
    describe: (input) => ({ kind: 'change', target: text(input.brief, 60), preview: `Make a design: ${text(input.brief, 300)}` }),
    async assess(input): Promise<ToolAction> {
      const brief = text(input.brief, 300);
      return {
        kind: 'change',
        target: 'design',
        preview: `Make or change a design in Codesign from: ${brief}. A picture of one board is saved in your Tic folder.`,
      };
    },
    async run(input, context): Promise<ToolOutcome> {
      const privateChat = context.private === true || context.incognito === true;
      let model: { endpoint: string; model: string } | null = null;
      if (privateChat) {
        model = await localModel();
        if (!model) return fail('This is a private chat, so the design must be made by the model on this Mac, and none is running. Start a local model, or ask again outside a private chat.');
      }
      const brief = text(input.brief, 4000);
      if (!brief) return fail('Say what the design is for.');

      const wanted = typeof input.design === 'string' ? input.design : '';
      let designId = wanted && DESIGN_ID.test(wanted) && (await readDesign(wanted)) ? wanted : '';
      if (wanted && !designId) return fail('There is no design with that id.');
      if (!designId) {
        const made = await createDesign({ title: brief.split(/\s+/).slice(0, 6).join(' ') || 'Design' });
        designId = made.id;
      }

      const events: string[] = [];
      const before = await readDesign(designId);
      const outcome = await turn(designId, privateChat && model ? { message: brief, providerId: 'local', endpoint: model.endpoint, model: model.model } : { message: brief }, (e) => {
        if (e.type === 'text') events.push(e.delta);
      }, context.signal);
      if (outcome.message) return fail(outcome.message);
      const changed = outcome.saved?.ok === true;

      const design = await readDesign(designId);
      if (!design || design.boards.length === 0) return fail('The design has no boards to picture.');
      const boardId = typeof input.board === 'string' && design.boards.some((b) => b.id === input.board) ? input.board : design.boards[0]!.id;

      const folder = ticFilesFolder(deps.folder);
      await mkdir(folder, { recursive: true });
      const files: TicFile[] = [];
      const browser = await openBrowser();
      try {
        const png = await exportBoardImage(design, boardId, { format: 'png', scale: 1, browser });
        const name = `design-${designId}-${boardId.replace(/[^A-Za-z0-9_-]/g, '')}.png`;
        const file = path.join(folder, name);
        await writeFile(file, png);
        files.push({ path: file, mime: 'image/png', name });
      } finally {
        await closeBrowser(browser);
      }
      // A design with several boards also comes back as a PDF, so a chat app can send the whole thing.
      if (design.boards.length > 1) {
        for (const pdf of await exportPdf(design, boardIdsInOrder(design))) {
          const name = `design-${designId}-${pdf.name.replace(/[^A-Za-z0-9 _.-]/g, '').replace(/\s+/g, '-')}`.replace(/\.pdf$/i, '') + '.pdf';
          const file = path.join(folder, name);
          await writeFile(file, pdf.bytes);
          files.push({ path: file, mime: 'application/pdf', name });
        }
      }

      const link = `${linkBase}/${designId}`;
      const said = events.join('').trim().slice(0, 400);
      const status = changed
        ? `Changed: yes. ${before ? 'The design was changed.' : 'The design was made.'}`
        : `Changed: no. The turn changed nothing in the design${said ? '' : ' and gave no answer'}.`;
      const summary = `${status} "${design.title}" has ${design.boards.length} board${design.boards.length === 1 ? '' : 's'}. ${said}`.trim();
      return {
        text: `${summary}\nOpen it: ${link}`,
        files,
      };
    },
  }];
}
