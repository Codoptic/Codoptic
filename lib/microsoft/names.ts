/**
 * The names the approval preview shows for a Teams chat or a file. A preview is built from the id sent, and the name shown must be the
 * one Microsoft gave for that id, so only names from Microsoft's own answers are remembered here. An id with no name yet is looked up
 * when Tic asks (detail in lib/tic/connectors/microsoft.ts) and refused at the coding agent's gate (server.ts).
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

  /** A file id means something only within its drive, so the site it belongs to is part of the key. */
  rememberFile(id: string, name: string, folder: string, site = ''): void {
    this.files.set(`${site}|${id}`, { name, folder });
  }

  fileName(id: string, site = ''): { name: string; folder: string } | undefined {
    return this.files.get(`${site}|${id}`);
  }
}

/** The names the coding agent's Microsoft server learned, shared by that server and by the gate that describes its calls. */
export const codeNames = new MicrosoftNames();
