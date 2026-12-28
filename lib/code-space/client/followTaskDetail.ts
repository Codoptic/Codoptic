import type { TaskDetail } from '@/lib/code-space/runtime/taskBoard';

/**
 * Follow one task's conversation. A stream is read as it arrives. A JSON snapshot (tests, or a server that does not stream)
 * is returned once so the caller can poll.
 */
export async function followTaskDetail(
  url: string,
  onDetail: (detail: TaskDetail) => void,
  signal: AbortSignal,
): Promise<'stream' | 'json'> {
  const response = await fetch(url, { cache: 'no-store', headers: { accept: 'text/event-stream' }, signal });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string | { message?: string } } | null;
    const message = typeof body?.error === 'string' ? body.error : body?.error?.message;
    throw new Error(message ?? 'That conversation could not be read.');
  }
  const type = response.headers.get('content-type') ?? '';
  if (!type.includes('text/event-stream') || !response.body) {
    onDetail((await response.json()) as TaskDetail);
    return 'json';
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (!signal.aborted) {
    const { done, value } = await reader.read();
    if (done) buffer += `${decoder.decode()}\n\n`;
    else buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split('\n\n');
    buffer = done ? '' : (frames.pop() ?? '');
    for (const frame of frames) {
      if (frame.startsWith('event: gone')) throw new Error('That task is no longer kept.');
      const data = frame.split('\n').filter((line) => line.startsWith('data: ')).map((line) => line.slice(6)).join('\n');
      if (!data) continue;
      onDetail(JSON.parse(data) as TaskDetail);
    }
    if (done) break;
  }
  return 'stream';
}
