import type { CodeSpaceClarifyingQuestion } from '@/lib/code-space/core';
import { questionLabels } from '@/lib/code-space/clarificationAnswers';
import { escapeHtml, markdownHtml } from '@/lib/outbound/email';
import { phoneText, plainText } from '@/lib/outbound/markdown';
import { withDiagramWords } from '@/lib/outbound/diagramSpans';

const DIAGRAM_WORDS = 'Diagram: open it in Codoptic';
import { redactSecretText } from '@/lib/security/secrets';
import { REPLY_MARKER } from './replies';

/** One thing to tell a person, before it takes the shape of an email or a phone notification. Secrets are removed when it is drawn. */
export interface AlertMessage {
  headline: string;
  project: string;
  task: string;
  /** The question, or what happened, in the run's own words. */
  body?: string;
  /** Exactly what a request would do. Shown as code. */
  detail?: string;
  /** Answers, most useful first. `say` is what a reply carries. */
  choices: Array<{ label: string; description?: string; say: string; suggested?: boolean; tone: 'go' | 'stop' | 'plain' }>;
  /** What words of the person's own do. Absent when there is nothing to answer. */
  ownWords?: string;
  /** What happens when nobody answers. */
  otherwise?: string;
  /** The run on the phone page, when a phone is paired. */
  open?: string;
  urgent: boolean;
}

export function questionMessage(base: Pick<AlertMessage, 'project' | 'task'>, asked: { question: CodeSpaceClarifyingQuestion; number: number; of: number }): AlertMessage {
  const { question, number, of } = asked;
  const about = new Map(question.options?.map((option) => [option.label, option]));
  return {
    ...base,
    headline: of > 1 ? `Question ${number} of ${of}` : 'A question for you',
    body: question.question,
    detail: undefined,
    choices: questionLabels(question).map((label, index) => ({ label, description: about.get(label)?.description, say: String(index + 1), suggested: about.get(label)?.recommended, tone: 'plain' })),
    ownWords: question.allowMultiple ? 'Pick one, send several numbers such as 1 3, or choose Other to write your own answer.' : 'Pick one, or choose Other to write your own answer.',
    otherwise: 'It waits until you answer.',
    urgent: true,
  };
}

const NTFY_BYTES = 3_800;
const NTFY_DETAIL_CHARS = 1_200;
const EMAIL_DETAIL_CHARS = 6_000;
/** ntfy shows at most three buttons. */
const NTFY_BUTTONS = 3;

const titleOf = ({ headline, project }: Pick<AlertMessage, 'headline' | 'project'>) => (/[?!.]$/.test(headline) ? `${headline} (${project})` : `${headline}: ${project}`);

/** One line that says which request this is about. */
export const brief = (text: string, most = 90) => {
  const line = text.trim().split('\n')[0]!;
  return line.length > most ? `${line.slice(0, most).replace(/\s+\S*$/, '')}…` : line;
};
/** The first `most` characters, never ending on half of an emoji. */
const clip = (text: string, most: number) => {
  if (text.length <= most) return text;
  const cut = most - (/[\uD800-\uDBFF]/.test(text.charAt(most - 1)) ? 1 : 0);
  return `${text.slice(0, cut)}\n(${text.length - cut} more characters are not shown. Read all of it in Codoptic before you approve.)`;
};

function clipBytes(text: string, most: number): string {
  if (Buffer.byteLength(text) <= most) return text;
  let end = Math.min(text.length, most);
  while (Buffer.byteLength(text.slice(0, end)) > most - 3) end = Math.floor(end * 0.95);
  return `${text.slice(0, end)}…`;
}

export interface NtfyMessage {
  title: string;
  message: string;
  priority: number;
  tags: string[];
  click?: string;
  actions?: Array<{ action: 'http'; label: string; url: string; method: 'POST'; body: string; clear: true } | { action: 'view'; label: string; url: string; clear: true }>;
}

/** The phone notification. `replyTo` is where its buttons post; without a code it only tells. */
export function ntfyMessage(message: AlertMessage, reply?: { code: string; url: string }): NtfyMessage {
  const buttons = message.choices.slice(0, NTFY_BUTTONS);
  // Numbered when the buttons cannot say it all: a cut label, a description, or more answers than buttons.
  const list = message.choices.some((choice) => /^\d+$/.test(choice.say)) ? message.choices.map((choice) => `${choice.say}. ${choice.label}${choice.suggested ? ' (suggested)' : ''}${choice.description ? `: ${choice.description}` : ''}`) : [];
  // A diagram has no place on a phone notification: its words say where to see it.
  // The run's words are Markdown: a phone shows them as plain words. The detail is never read, so a command stays exact.
  const body = message.body ? phoneText(withDiagramWords(message.body, DIAGRAM_WORDS)) : undefined;
  const text = [
    body ?? phoneText(message.task),
    message.detail && clip(message.detail, NTFY_DETAIL_CHARS),
    list.join('\n'),
    reply && message.ownWords && `${message.ownWords} For Other, tap this message and write.`,
    message.otherwise,
    !reply && message.urgent && 'Answer in Codoptic on your Mac.',
  ].filter(Boolean).join('\n\n');
  return {
    title: redactSecretText(titleOf(message)).slice(0, 120),
    // What is asked comes first. The request it belongs to, often long, is only there to place it.
    message: clipBytes(redactSecretText([text, message.body ? `About: ${brief(phoneText(message.task))}` : ''].filter(Boolean).join('\n\n')), NTFY_BYTES),
    priority: message.urgent ? 4 : 3,
    tags: [message.urgent ? 'raised_hand' : 'white_check_mark'],
    ...(reply
      ? {
          // The run itself when a phone is paired: words can be written there too, with the whole story in view.
          click: message.open ?? reply.url,
          actions: buttons.map((choice) => ({ action: 'http' as const, label: redactSecretText(choice.label).slice(0, 40), url: reply.url, method: 'POST' as const, body: `${reply.code} ${choice.say}`, clear: true as const })),
        }
      : message.open
        ? {
            click: message.open,
            // Answers from ntfy are off: one link opens the question where the phone's own sign-in applies.
            ...(message.choices.length ? { actions: [{ action: 'view' as const, label: 'Open to answer', url: message.open, clear: true as const }] } : {}),
          }
        : {}),
  };
}

export interface MailMessage {
  subject: string;
  text: string;
  html: string;
}

/**
 * The email, as plain words and as a page. Each answer is a link that opens a reply with it already written. The run's words
 * are Markdown and are drawn as such; `detail`, what a yes would do, is shown exactly as written.
 */
export function mailMessage(message: AlertMessage, reply?: { code: string; address: string }): MailMessage {
  const clean = (text: string) => redactSecretText(text);
  /** One line of the run's words, without its Markdown marks. */
  const words = (text: string) => plainText(clean(text));
  const title = clean(titleOf(message));
  const subject = reply ? `${title} [Codoptic ${reply.code}]` : title;
  const detail = message.detail ? clean(clip(message.detail, EMAIL_DETAIL_CHARS)) : '';
  const body = message.body ? clean(message.body) : '';
  const about = `${words(message.project)}: ${words(brief(message.task, 140))}`;
  const answerNote = reply && [message.choices.length ? 'Choose an answer and press send, or reply to this email.' : 'Reply to this email.', message.ownWords, 'The first reply counts, within 24 hours.'].filter(Boolean).join(' ');

  const text = [
    words(message.headline),
    about,
    body && plainText(body),
    detail,
    reply && message.choices.map((choice) => `  ${choice.say}${choice.say.toLowerCase() === choice.label.toLowerCase() ? '' : `  ${words(choice.label)}`}${choice.suggested ? ' (suggested)' : ''}${choice.description ? `: ${words(choice.description)}` : ''}`).join('\n'),
    answerNote,
    message.open && `Open the session: ${message.open}`,
    message.otherwise,
    !reply && message.urgent && 'Answer in Codoptic on your Mac.',
    reply && `----- ${REPLY_MARKER} -----`,
  ].filter(Boolean).join('\n\n');

  const colour = { go: '#3b5bdb', stop: '#c92a2a', plain: '#3b5bdb' };
  const link = (say: string) => `mailto:${encodeURIComponent(reply!.address)}?subject=${encodeURIComponent(`Re: ${subject}`)}&body=${encodeURIComponent(say)}`;
  const choices = reply
    ? message.choices
        .map((choice, index) => {
          const filled = choice.suggested || (index === 0 && choice.tone === 'go');
          const tone = colour[choice.tone];
          return `<tr><td style="padding:0 0 8px"><a href="${escapeHtml(link(choice.say))}" style="display:block;padding:12px 16px;border:1px solid ${tone};border-radius:8px;text-decoration:none;font-weight:600;color:${filled ? '#ffffff' : tone};background:${filled ? tone : '#ffffff'}">${escapeHtml(words(choice.label))}${choice.suggested ? ' <span style="font-weight:400">(suggested)</span>' : ''}${choice.description ? `<br><span style="font-weight:400;font-size:14px">${escapeHtml(words(choice.description))}</span>` : ''}</a></td></tr>`;
        })
        .join('') +
      // An empty reply, for the person's own words.
      (message.choices.length && message.ownWords
        ? `<tr><td style="padding:0 0 8px"><a href="${escapeHtml(link(''))}" style="display:block;padding:12px 16px;border:1px solid #8a90a0;border-radius:8px;text-decoration:none;font-weight:600;color:#1b1e27;background:#ffffff">Other</a></td></tr>`
        : '')
    : '';
  const small = 'margin:16px 0 0;font-size:14px;line-height:20px;color:#5b6270';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"></head><body style="margin:0;background:#f4f5f8"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #dfe2ea;border-radius:12px;font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#1b1e27"><tr><td style="padding:24px"><p style="margin:0;font-size:14px;line-height:20px;color:#5b6270">${escapeHtml(about)}</p><h1 style="margin:6px 0 0;font-size:20px;line-height:28px">${escapeHtml(words(message.headline))}</h1>${body ? `<div style="margin:12px 0 0;font-size:16px;line-height:24px">${markdownHtml(body)}</div>` : ''}${detail ? `<pre style="margin:16px 0 0;padding:12px;background:#f4f5f8;border-radius:8px;font:13px/20px Menlo,Consolas,monospace;white-space:pre-wrap;word-break:break-word">${escapeHtml(detail)}</pre>` : ''}${choices ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:20px;font-size:16px;line-height:22px">${choices}</table>` : ''}${answerNote ? `<p style="${small}">${escapeHtml(answerNote)}</p>` : ''}${message.open ? `<p style="${small}"><a href="${escapeHtml(message.open)}" style="color:#3b5bdb">Open the run on your phone</a></p>` : ''}${message.otherwise ? `<p style="${small}">${escapeHtml(message.otherwise)}</p>` : ''}${!reply && message.urgent ? `<p style="${small}">Answer in Codoptic on your Mac.</p>` : ''}</td></tr></table>${reply ? `<p style="font-size:12px;color:#5b6270">----- ${REPLY_MARKER} -----</p>` : ''}</td></tr></table></body></html>`;
  return { subject, text, html };
}
