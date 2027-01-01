/**
 * The names the approval preview shows for a Teams chat or a file. A preview is built from the id sent, and the name shown must be the
 * one Microsoft gave for that id. So a name is remembered only from what was listed or read in the same run; an id never listed or read
 * has no name, and the tool refuses before it asks (lib/tic/connectors/microsoft.ts).
 */

export class MicrosoftNames {
  private readonly chats = new Map<string, string>();
  private readonly files = new Map<string, { name: string; folder: string }>();

  /** How a chat is named in words: its topic, or the members of a chat with no topic. */
  rememberChat(id: string, topic: string, members: string[]): void {
    this.chats.set(id, topic ? `the chat “${topic}”` : `the chat with ${members.join(', ') || 'no names given'}`);
  }

  chatName(id: string): string | undefined {
    return this.chats.get(id);
  }

  rememberFile(id: string, name: string, folder: string): void {
    this.files.set(id, { name, folder });
  }

  fileName(id: string): { name: string; folder: string } | undefined {
    return this.files.get(id);
  }
}

/** The names the coding agent's Microsoft server learned, shared by that server and by the gate that describes its calls. */
export const codeNames = new MicrosoftNames();
