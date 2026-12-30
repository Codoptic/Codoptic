/**
 * Sends the files a tool result carries to the channel the request came from. The app and the phone show files inside the
 * chat itself, so they are not sent here. A file that cannot be sent is said in words, with where it is kept.
 */
import { checkTicFile, tooBigWords, limitMb, safeName, type FileChannel } from './files';
import { ticFilesFolder } from './tools/work';
import { splitPages } from './fileShow';
import type { TicFile, Via } from './types';

const CHANNELS: ReadonlySet<string> = new Set(['telegram', 'slack', 'whatsapp', 'email']);
const NAMES: Record<FileChannel, string> = { telegram: 'Telegram', slack: 'Slack', whatsapp: 'WhatsApp', email: 'email' };

async function sayWords(ticId: string, channel: FileChannel, text: string): Promise<void> {
  if (channel === 'telegram') await (await import('./channels/telegram')).sendToOwner(ticId, text).catch(() => false);
  else if (channel === 'slack') await (await import('./channels/slack')).sendSlackToOwner(ticId, text).catch(() => false);
  else if (channel === 'whatsapp') await (await import('./channels/whatsapp')).sendWhatsAppToOwner(ticId, text).catch(() => false);
  else await (await import('./channels/email')).sendEmailToOwner(ticId, 'Tic file', text).catch(() => false);
}

export async function deliverFiles(ticId: string, via: Via, files: TicFile[], folder: string = ticFilesFolder()): Promise<void> {
  if (!CHANNELS.has(via)) return;
  const channel = via as FileChannel;
  // A document's first-page picture goes with the document in the chat; it is not a file of its own here.
  for (const file of splitPages(files).cards) {
    const checked = await checkTicFile(file, folder);
    if (!checked.ok) {
      await sayWords(ticId, channel, checked.words);
      continue;
    }
    if (checked.size > limitMb(channel, checked.mime) * 1024 * 1024) {
      await sayWords(ticId, channel, tooBigWords(checked.file, channel, checked.size, folder));
      continue;
    }
    const sent = await sendTo(channel, ticId, checked);
    if (!sent) {
      const rel = file.path.startsWith(folder) ? file.path.slice(folder.length).replace(/^[\\/]/, '') : safeName(file.name);
      await sayWords(ticId, channel, `${safeName(file.name)} could not be sent to ${NAMES[channel]}. It is kept in your Tic folder at ${rel}.`);
    }
  }
}

type Checked = Extract<Awaited<ReturnType<typeof checkTicFile>>, { ok: true }>;

async function sendTo(channel: FileChannel, ticId: string, file: Checked): Promise<boolean> {
  if (channel === 'telegram') return (await import('./channels/telegram')).sendFileToOwner(ticId, file);
  if (channel === 'slack') return (await import('./channels/slack')).sendFileToOwnerSlack(ticId, file);
  if (channel === 'whatsapp') return (await import('./channels/whatsapp')).sendFileToOwnerWhatsApp(ticId, file);
  return (await import('./channels/email')).sendFileToOwnerEmail(ticId, file);
}
