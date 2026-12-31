/**
 * Runs one document request through a model that can call make_document. The request goes in; each call runs; the model
 * reads each result until it stops calling. Only the last finished file is kept, so the chat gets one file. The model
 * is passed in: a scripted one in tests, the free provider in the live run.
 */
import type { AssistantTurn, ChatMessage, ToolResultMessage, ToolSpec } from '@/lib/agent/providers/types';
import { MAKE_DOCUMENT_SPEC, runMakeDocument, type PageLook, type Drafts } from './tool';
import { noteOpenFigures } from './figureGate';
import { givenOfMessages } from './givenWords';
import type { TurnStream } from '@/lib/codesign/agent/loop';

/** One model step: the messages so far and the tools, and the reply. */
export type DocTurn = (messages: ChatMessage[], tools: ToolSpec[]) => Promise<AssistantTurn>;

export interface DocRun {
  /** The model stopped calling tools with a reply, and a file was made. False when it ran out of steps, gave no reply, or made no file. */
  finished: boolean;
  /** Calls to make_document. */
  calls: number;
  /** The model's last reply, which says what was made. */
  final: string;
  /** The finished file only, for the chat. */
  files: { path: string; mime: string; name: string }[];
  /** Figures the run was never given that are still in each file. Nothing is appended to `final` here. */
  unsourced: Map<string, string[]>;
}

export const DOCUMENT_SYSTEM = 'You make Word reports, PowerPoint decks, Excel workbooks and letters with the make_document tool. Use only the facts the person gave. After each call, read the result: if it names a page to fix, change only that page. When the file is right, reply in one short sentence and stop calling tools.';

/** `ask` is the run's own model as a stream, for the claim check of each file (claimGate.ts). Left out, no claim is checked. */
export async function runDocumentRequest(request: string, turn: DocTurn, folder: string, look?: PageLook, maxSteps = 10, ask?: TurnStream): Promise<DocRun> {
  const tools: ToolSpec[] = [{ name: MAKE_DOCUMENT_SPEC.name, description: MAKE_DOCUMENT_SPEC.description, inputSchema: MAKE_DOCUMENT_SPEC.inputSchema }];
  const messages: ChatMessage[] = [
    { role: 'system', content: DOCUMENT_SYSTEM },
    { role: 'user', content: request },
  ];
  let calls = 0;
  const drafts: Drafts = new Map();
  let final = '';
  let finished = false;
  let files: DocRun['files'] = [];
  const unsourced = new Map<string, string[]>();
  for (let step = 0; step < maxSteps; step++) {
    const reply = await turn(messages, tools);
    if (reply.toolCalls.length === 0) {
      final = reply.text.trim();
      // A reply that says a file is made is not enough: the run is finished only when a file exists for the chat.
      finished = final.length > 0 && files.length > 0;
      break;
    }
    messages.push({ role: 'assistant', content: reply.text, toolCalls: reply.toolCalls });
    const results: ToolResultMessage[] = [];
    for (const call of reply.toolCalls) {
      if (call.name !== MAKE_DOCUMENT_SPEC.name) {
        results.push({ toolCallId: call.id, content: `There is no tool called ${call.name}. Use make_document.`, isError: true });
        continue;
      }
      if (call.invalidArguments) {
        results.push({ toolCallId: call.id, content: `The arguments were not valid JSON: ${call.invalidArguments}. Send the same call again with valid JSON.`, isError: true });
        continue;
      }
      calls++;
      const out = await runMakeDocument(call.input, folder, look, drafts, { given: () => givenOfMessages(messages), ...(ask ? { ask } : {}) });
      if (!out.failed && out.files?.length) files = out.files;
      if (!out.failed) noteOpenFigures(unsourced, out.unsourced);
      results.push({ toolCallId: call.id, content: out.text, isError: out.failed });
    }
    messages.push({ role: 'tool', content: '', toolResults: results });
  }
  return { finished, calls, final, files, unsourced };
}
