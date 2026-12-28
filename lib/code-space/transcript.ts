import type { CodeSpaceMessage } from './core';

const HEADINGS: Record<CodeSpaceMessage['role'], string> = { user: 'You', assistant: 'Agent', system: 'Notice', tool: 'Tool', reasoning: 'Thinking' };

/**
 * A conversation as a Markdown file a person can keep or hand to someone else. The model's thinking is left out:
 * it is working notes, not part of what was said.
 */
export function conversationMarkdown(title: string, messages: readonly CodeSpaceMessage[]): string {
  const parts = messages
    .filter((message) => message.role !== 'reasoning' && message.content.trim())
    .map((message) => `## ${HEADINGS[message.role]}\n\n_${new Date(message.createdAt).toISOString()}_\n\n${message.content.trim()}`);
  return `# ${title.replace(/\s+/g, ' ').trim() || 'Conversation'}\n\n${parts.join('\n\n')}\n`;
}

/** A conversation as JSON a person or another tool can keep. Thinking is left out, the same as the Markdown file. */
export function conversationJson(title: string, messages: readonly CodeSpaceMessage[]): string {
  return `${JSON.stringify({
    title: title.replace(/\s+/g, ' ').trim() || 'Conversation',
    messages: messages
      .filter((message) => message.role !== 'reasoning' && message.content.trim())
      .map((message) => ({ role: message.role, content: message.content.trim(), createdAt: message.createdAt })),
  }, null, 2)}\n`;
}

/** A file name that any system accepts. */
export function conversationFileName(title: string, ext: 'md' | 'json' = 'md'): string {
  const stem = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return `${stem || 'conversation'}.${ext}`;
}
