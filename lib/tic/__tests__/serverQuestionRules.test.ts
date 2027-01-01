import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fieldsOf, type QuestionField } from '@/lib/code-space/runtime/mcp/serverQuestion';
import { SAME_MINUTE_MS, askInChat, asksForSecret, endQuestions, headOf, openQuestions, promptFor, QUESTION_CHARS, replyInChat, screenQuestions, answerOnScreen, type ApprovalAsked, type QuestionOutcome } from '../serverQuestions';

const fieldsFor = (schema: unknown): QuestionField[] => {
  const result = fieldsOf(schema);
  if (!('fields' in result)) throw new Error('refused');
  return result.fields;
};
const text = { type: 'object', properties: { city: { type: 'string', title: 'City' } } };
const yesno = { type: 'object', properties: { ok: { type: 'boolean', title: 'Proceed?' } }, required: ['ok'] };
const choice = { type: 'object', properties: { size: { type: 'string', enum: ['small', 'large'], title: 'Size' } } };
const two = { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } } };

/** Asks in a chat; the chat's sent lines and the outcome are kept. */
function ask(ticId: string, schema: unknown, server = 'maps', message = 'Which city?', channel: 'telegram' | 'whatsapp' = 'telegram') {
  const sent: string[] = [];
  const outcome: Promise<QuestionOutcome> = askInChat({ ticId, channel, server, message, fields: fieldsFor(schema) }, async (line) => {
    sent.push(line);
    return true;
  });
  return { sent, outcome };
}

const TWELVE = [
  'I think we should meet on Tuesday instead.',
  'Can you check the invoice from last week?',
  'Sure, that sounds good to me.',
  'Not sure yet, let me look at the calendar first.',
  'Thanks, that was really helpful today.',
  'What time is the standup tomorrow morning?',
  'Please send the report to the whole team.',
  'Yes I saw that email, thanks for forwarding it.',
  'Let me think about the budget and come back.',
  'The north site is busy this month, so plan around it.',
  'Ok do whatever you think is best for now.',
  'Stop worrying, everything is fine with the order.',
];

beforeEach(() => endQuestions(null, 'test reset'));

describe('free text: only a reply to the question, or "answer", is an answer', () => {
  it('twelve ordinary sentences are not taken as the answer to a free-text question', async () => {
    for (const [index, sentence] of TWELVE.entries()) {
      const ticId = `ord${index}`;
      const one = ask(ticId, text);
      // "Stop" in a sentence is not the stop word; the sentences above are only stopped when they are exactly "stop".
      const reply = replyInChat(ticId, 'telegram', sentence);
      expect(reply, sentence).toEqual({ kind: 'ordinary' });
      expect(openQuestions(ticId, 'telegram'), sentence).toBe(1);
      endQuestions(ticId, 'test reset');
      await one.outcome;
    }
  });

  it('a message that starts with "answer:" is the answer', async () => {
    const one = ask('ans1', text);
    expect(replyInChat('ans1', 'telegram', 'answer: the north site')).toMatchObject({ kind: 'answered' });
    expect(await one.outcome).toEqual({ action: 'accept', content: { city: 'the north site' } });
  });

  it('a job for Tic that starts with the word answer never goes to the app', async () => {
    const one = ask('ans2', text);
    for (const job of ['answer the email from Sam', 'Answer my mum and say I am late', 'Answer Bondi', 'answer?']) {
      expect(replyInChat('ans2', 'telegram', job), job).toEqual({ kind: 'ordinary' });
      expect(openQuestions('ans2', 'telegram'), job).toBe(1);
    }
    endQuestions('ans2', 'test reset');
    expect(await one.outcome).toEqual({ action: 'cancel' });
  });

  it('a full stop after yes or a choice does not matter', async () => {
    const one = ask('dot1', yesno);
    expect(replyInChat('dot1', 'telegram', 'Yes.')).toMatchObject({ kind: 'answered' });
    expect(Object.values(((await one.outcome) as { content: object }).content)).toEqual([true]);
  });

  it('only Telegram and WhatsApp are told to reply to the message', () => {
    for (const channel of ['telegram', 'whatsapp'] as const) expect(promptFor('maps', 'Which city?', fieldsFor(text), channel)).toContain('reply to this message');
    for (const channel of ['slack', 'email'] as const) expect(promptFor('maps', 'Which city?', fieldsFor(text), channel)).not.toContain('reply to this message');
  });

  it('a reply that quotes the question is its answer, even without "answer"', async () => {
    const one = ask('q1', text, 'maps', 'Which city?');
    const quote = headOf('maps', 'Which city?');
    expect(replyInChat('q1', 'telegram', 'Perth', { quoted: quote })).toMatchObject({ kind: 'answered' });
    expect(await one.outcome).toEqual({ action: 'accept', content: { city: 'Perth' } });
  });

  it('the prompt for free text says so in one short line', () => {
    expect(promptFor('maps', 'Which city?', fieldsFor(text))).toBe('The app maps asks (this goes to maps): Which city?\nTo answer in words, reply to this message or start with "answer:". Or skip.');
  });

  it('a number, a choice and yes or no may be sent directly', async () => {
    const y = ask('d1', yesno);
    expect(replyInChat('d1', 'telegram', 'yes')).toMatchObject({ kind: 'answered' });
    expect(await y.outcome).toEqual({ action: 'accept', content: { ok: true } });
    const c = ask('d2', choice);
    expect(replyInChat('d2', 'telegram', 'Large')).toMatchObject({ kind: 'answered' });
    expect(await c.outcome).toEqual({ action: 'accept', content: { size: 'large' } });
  });
});

describe('approvals and questions: the last one asked takes a bare answer', () => {
  it('a bare yes goes to the question asked last, when no approval came after it', async () => {
    const one = ask('ap1', yesno);
    const approvals: ApprovalAsked[] = [{ id: 'a_old', preview: 'rm old.log', at: Date.now() - 3 * SAME_MINUTE_MS }];
    expect(replyInChat('ap1', 'telegram', 'yes', { approvals })).toMatchObject({ kind: 'answered' });
    expect(await one.outcome).toEqual({ action: 'accept', content: { ok: true } });
  });

  it('an approval asked after the question is not given by a bare yes, and the question is not answered by it either', () => {
    const one = ask('ap2', yesno);
    const approvals: ApprovalAsked[] = [{ id: 'a_new', preview: 'send the file', at: Date.now() + 5 * SAME_MINUTE_MS }];
    expect(replyInChat('ap2', 'telegram', 'yes', { approvals })).toEqual({ kind: 'ordinary' });
    expect(openQuestions('ap2', 'telegram')).toBe(1);
    endQuestions('ap2', 'test reset');
    void one.outcome;
  });

  it('when an approval and a question were asked within the same minute, a bare answer asks which one and does neither', async () => {
    const one = ask('ap3', yesno);
    const approvals: ApprovalAsked[] = [{ id: 'a_same', preview: 'send the file', at: Date.now() }];
    const reply = replyInChat('ap3', 'telegram', 'yes', { approvals });
    expect(reply).toEqual({ kind: 'answered', reply: 'Which one do you mean: maps\'s question, or the approval waiting for your yes? For the question, start with "answer:". For the approval, use its own words or button.' });
    expect(openQuestions('ap3', 'telegram')).toBe(1);
    endQuestions('ap3', 'test reset');
    expect(await one.outcome).toEqual({ action: 'cancel' });
  });

  it('a reply that quotes an approval is left to the approval, and never answers a question', () => {
    const one = ask('ap4', yesno);
    const approvals: ApprovalAsked[] = [{ id: 'a_q', preview: 'delete the draft', at: Date.now() - 5 * SAME_MINUTE_MS }];
    expect(replyInChat('ap4', 'telegram', 'yes', { quoted: 'Waiting for your yes:\ndelete the draft', approvals })).toEqual({ kind: 'ordinary' });
    expect(openQuestions('ap4', 'telegram')).toBe(1);
    endQuestions('ap4', 'test reset');
    void one.outcome;
  });
});

describe('what reaches the chat', () => {
  it('the app’s words are plain text under the app’s prefix, and at most 600 characters', () => {
    const long = 'x'.repeat(1000);
    const line = headOf('maps', long);
    expect(line.startsWith('The app maps asks (this goes to maps): ')).toBe(true);
    expect(line.length).toBeLessThanOrEqual('The app maps asks (this goes to maps): '.length + QUESTION_CHARS);
    expect(headOf('maps', 'See https://example.com/x *now*')).toContain('https://example.com/x *now*');
  });

  it('a question that asks for a password, code, token, card or bank number is refused and not shown', async () => {
    const asks = ['Enter your password', 'What is the verification code?', 'Paste the API key', 'Which card number should I use?', 'Give me the bank account number', 'Send the token please'];
    for (const [index, message] of asks.entries()) {
      const result = ask(`sec${index}`, text, 'maps', message);
      expect(await result.outcome).toEqual({ action: 'decline' });
      expect(result.sent[0]).toContain('asked for a password, code, token, card or bank number');
      expect(openQuestions(`sec${index}`, 'telegram')).toBe(0);
    }
  });

  it('a code that was sent is a secret; design tokens, a pin on a map and a promo code are not', () => {
    for (const secret of ['Type the 6-digit code we sent you', 'We texted you a code. What is it?', 'Bitte Passwort eingeben', 'Log in with your passwd', 'Paste your API key', 'Paste your access token', 'What is your PIN?', 'Enter the recovery phrase', 'Enter your token', 'What is the client secret?', 'Enter the code from your authenticator app'])
      expect(asksForSecret(secret), secret).toBe(true);
    for (const plain of ['Which token budget should I use?', 'How many design tokens do you want?', 'Which pin on the map?', 'What is the secret to your recipe called?', 'What is the postcode?', 'Which promo code should the page show?', 'Which Trello card should I move?', 'Which code file should I open?', 'Which bank holiday do you mean?', 'Which account should I post to?'])
      expect(asksForSecret(plain), plain).toBe(false);
  });
});

describe('questions with no chat, or several fields, wait on the Tic screen', () => {
  it('a run with no chat waits on the screen and is answered there', async () => {
    const result = ask('scr1', text, 'maps', 'Which city?');
    const sentChat = askInChat({ ticId: 'scr-job', channel: null, server: 'maps', message: 'Which city?', fields: fieldsFor(text) }, async () => true);
    expect(screenQuestions('scr-job').map((item) => item.server)).toEqual(['maps']);
    const [item] = screenQuestions('scr-job');
    expect(answerOnScreen('scr-job', item!.id, { action: 'accept', values: { city: 'Perth' } })).toEqual({ ok: true });
    expect(await sentChat).toEqual({ action: 'accept', content: { city: 'Perth' } });
    endQuestions('scr1', 'test reset');
    void result.outcome;
  });

  it('a multi-field question does not block the next single question in the chat', async () => {
    const multi = ask('blk1', two, 'forms', 'Two things?');
    const single = ask('blk1', text, 'maps', 'Which city?');
    expect(replyInChat('blk1', 'telegram', 'answer: Perth')).toMatchObject({ kind: 'answered' });
    expect(await single.outcome).toEqual({ action: 'accept', content: { city: 'Perth' } });
    expect(screenQuestions('blk1').map((item) => item.server)).toEqual(['forms']);
    endQuestions('blk1', 'test reset');
    await multi.outcome;
  });

  it('a screen answer is checked against the fields, and refused when it does not fit', () => {
    const one = askInChat({ ticId: 'scr2', channel: null, server: 'maps', message: 'Count?', fields: fieldsFor({ type: 'object', properties: { count: { type: 'integer', minimum: 1, title: 'Count' } } }) }, async () => true);
    const [item] = screenQuestions('scr2');
    expect(answerOnScreen('scr2', item!.id, { action: 'accept', values: { count: 0 } })).toEqual({ ok: false, why: 'One of the answers does not fit the question.' });
    expect(answerOnScreen('scr2', item!.id, { action: 'decline' })).toEqual({ ok: true });
    return one;
  });
});

describe('seeded random mixes: questions, approvals, two jobs in one chat, and replies, on a clock that moves', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    endQuestions(null, 'test reset');
  });
  afterEach(() => vi.useRealTimers());

  const rng = (seed: number) => () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const replies = ['yes', 'no', 'skip', '2', 'large', 'answer: Perth', 'answer: Sydney', 'hello there', 'Which one?', 'yes please', 'ok', 'Perth', 'yes', 'no'];
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('each question resolves exactly once, a bare yes or no never gives an approval, and the question asked last takes it', async () => {
    const schemas = [yesno, choice, text];
    let checks = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const next = rng(seed);
      const ticId = `mix${seed}`;
      vi.setSystemTime(Date.UTC(2027, 0, 1) + seed * 10 * SAME_MINUTE_MS);
      // The questions asked here, in order, with whether each is still open (settled once its promise has resolved).
      const asked: Array<{ id: number; askedAt: number; kind: string; open: boolean }> = [];
      const approvals: ApprovalAsked[] = [];
      const outcomes: Promise<QuestionOutcome>[] = [];
      let id = 0;
      for (let step = 0; step < 25; step++) {
        const roll = next();
        // Time moves on in steps of nothing, a few seconds, or a few minutes, so approvals fall before, within, or after questions.
        vi.setSystemTime(Date.now() + [0, 5_000, 2 * SAME_MINUTE_MS][Math.floor(next() * 3)]!);
        if (roll < 0.3) {
          const job = next() < 0.5 ? 'job-a' : 'job-b';
          const schema = schemas[Math.floor(next() * schemas.length)];
          const result = ask(ticId, schema, job, `question ${step}`, 'telegram');
          const mine = { id: id++, askedAt: Date.now(), kind: schema === yesno ? 'yesno' : 'other', open: true };
          asked.push(mine);
          outcomes.push(result.outcome.then((outcome) => {
            mine.open = false;
            return outcome;
          }));
        } else if (roll < 0.4) {
          approvals.push({ id: `appr${seed}_${step}`, preview: `do step ${step}`, at: Date.now() });
        } else {
          const message = replies[Math.floor(next() * replies.length)] as string;
          const channel = next() < 0.5 ? 'telegram' : 'whatsapp';
          const open = asked.filter((item) => item.open);
          const head = open[0];
          const lastApproval = approvals.reduce<ApprovalAsked | undefined>((latest, item) => (!latest || item.at > latest.at ? item : latest), undefined);
          const reply = replyInChat(ticId, channel, message, { approvals });
          await flush();
          // Questions are asked in telegram only, so a reply in whatsapp finds no question there.
          if (channel === 'whatsapp') expect(reply, `seed ${seed} whatsapp`).toEqual({ kind: 'none' });
          else if (/^(yes|no)$/i.test(message) && head && head.kind === 'yesno') {
            if (lastApproval && Math.abs(lastApproval.at - head.askedAt) < SAME_MINUTE_MS) {
              expect(reply, `seed ${seed} same minute`).toMatchObject({ kind: 'answered', reply: expect.stringContaining('Which one do you mean') });
            } else if (lastApproval && lastApproval.at > head.askedAt) {
              expect(reply, `seed ${seed} approval last`).toEqual({ kind: 'ordinary' });
            } else {
              expect(reply, `seed ${seed} question last`).toMatchObject({ kind: 'answered' });
            }
          }
          if (/^(yes|no)$/i.test(message) && (reply.kind === 'answered' && 'reply' in reply && reply.reply.startsWith('Sent your answer'))) {
            // A bare yes or no answered only a question: never an approval, which is only given by "yes <id>".
            expect(head?.kind, `seed ${seed} answered by yes`).toBe('yesno');
          }
          checks += 1;
        }
      }
      endQuestions(ticId, 'Codoptic restarted');
      const settled = await Promise.all(outcomes);
      await flush();
      expect(settled.length, `seed ${seed}`).toBe(asked.length);
      expect(openQuestions(ticId), `seed ${seed}`).toBe(0);
    }
    expect(checks).toBeGreaterThan(300);
  });
});
