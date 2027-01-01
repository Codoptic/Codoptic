import { beforeEach, describe, expect, it } from 'vitest';
import { fieldsOf, type QuestionField } from '@/lib/code-space/runtime/mcp/serverQuestion';
import { askInChat, chatCanAnswer, endQuestions, openQuestions, promptFor, replyInChat, screenQuestions, type QuestionOutcome } from '../serverQuestions';

const fieldsFor = (schema: unknown): QuestionField[] => {
  const result = fieldsOf(schema);
  if (!('fields' in result)) throw new Error('refused');
  return result.fields;
};
const yesno = { type: 'object', properties: { ok: { type: 'boolean', title: 'Proceed?' } }, required: ['ok'] };
const choice = { type: 'object', properties: { size: { type: 'string', enum: ['small', 'large'], title: 'Size' } } };
const number = { type: 'object', properties: { count: { type: 'integer', minimum: 1, maximum: 5, title: 'Count' } } };
const text = { type: 'object', properties: { city: { type: 'string', title: 'City' } } };
const two = { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } } };

/** Asks in a chat and records what the chat was sent, and the outcome when it comes. */
function ask(ticId: string, channel: 'telegram' | 'whatsapp', schema: unknown, server = 'maps', message = 'Which one?') {
  const sent: string[] = [];
  const outcome = askInChat({ ticId, channel, server, message, fields: fieldsFor(schema) }, async (text) => {
    sent.push(text);
    return true;
  });
  return { sent, outcome };
}

describe('the reply rules, one question in a chat', () => {
  beforeEach(() => endQuestions(null, 'test reset'));

  it('a choice is taken by its number or its name, and the question is asked with the choices numbered', async () => {
    const one = ask('t1', 'telegram', choice);
    expect(one.sent[0]).toContain('1. small\n2. large');
    expect(replyInChat('t1', 'telegram', '2')).toEqual({ kind: 'answered', reply: 'Sent your answer to maps.' });
    expect(await one.outcome).toEqual({ action: 'accept', content: { size: 'large' } });
    const two2 = ask('t1', 'telegram', choice);
    expect(replyInChat('t1', 'telegram', 'Small')).toMatchObject({ kind: 'answered' });
    expect(await two2.outcome).toEqual({ action: 'accept', content: { size: 'small' } });
  });

  it('a choice reply that does not fit is an ordinary message, and the question stays open', async () => {
    const one = ask('t2', 'telegram', choice);
    expect(replyInChat('t2', 'telegram', '3')).toEqual({ kind: 'ordinary' });
    expect(replyInChat('t2', 'telegram', 'medium')).toEqual({ kind: 'ordinary' });
    expect(openQuestions('t2', 'telegram')).toBe(1);
    expect(replyInChat('t2', 'telegram', 'skip')).toMatchObject({ kind: 'answered' });
    expect(await one.outcome).toEqual({ action: 'decline' });
  });

  it('yes and no are taken, and another word is not', async () => {
    const one = ask('t3', 'whatsapp', yesno);
    expect(replyInChat('t3', 'whatsapp', 'maybe')).toEqual({ kind: 'ordinary' });
    expect(replyInChat('t3', 'whatsapp', 'No')).toMatchObject({ kind: 'answered' });
    expect(await one.outcome).toEqual({ action: 'accept', content: { ok: false } });
  });

  it('a number is taken when it fits the field, and refused by range', async () => {
    const one = ask('t4', 'telegram', number);
    expect(replyInChat('t4', 'telegram', '9')).toEqual({ kind: 'ordinary' });
    expect(replyInChat('t4', 'telegram', '2.5')).toEqual({ kind: 'ordinary' });
    expect(replyInChat('t4', 'telegram', '3')).toMatchObject({ kind: 'answered' });
    expect(await one.outcome).toEqual({ action: 'accept', content: { count: 3 } });
  });

  it('for a free text field the next message is the answer', async () => {
    const one = ask('t5', 'telegram', text);
    expect(replyInChat('t5', 'telegram', 'answer: Sydney, near the harbour')).toMatchObject({ kind: 'answered' });
    expect(await one.outcome).toEqual({ action: 'accept', content: { city: 'Sydney, near the harbour' } });
  });

  it('skip declines and stop cancels', async () => {
    const one = ask('t6', 'telegram', text);
    expect(replyInChat('t6', 'telegram', 'stop')).toEqual({ kind: 'stopped' });
    expect(await one.outcome).toEqual({ action: 'cancel' });
    const two2 = ask('t6', 'telegram', text);
    expect(replyInChat('t6', 'telegram', 'Skip')).toMatchObject({ kind: 'answered' });
    expect(await two2.outcome).toEqual({ action: 'decline' });
  });

  it('a form with more than one field waits on the Tic screen, so it does not hold up the chat, and the chat says where it is', async () => {
    const one = ask('t7', 'telegram', two);
    expect(one.sent[0]).toContain('It waits in Tic on this Mac.');
    expect(replyInChat('t7', 'telegram', 'anything')).toEqual({ kind: 'none' });
    expect(screenQuestions('t7')).toHaveLength(1);
    endQuestions('t7', 'the call ended');
    expect(await one.outcome).toEqual({ action: 'cancel' });
    expect(screenQuestions('t7')).toHaveLength(0);
  });

  it('a password, token or key is never asked in a chat', () => {
    expect(chatCanAnswer({ type: 'object', properties: { token: { type: 'string' } } })).toBe(false);
    expect(chatCanAnswer(choice)).toBe(true);
    expect(chatCanAnswer(two)).toBe(false);
  });

  it('the prompt keeps the server’s words as plain text, with what to reply', () => {
    expect(promptFor('maps', 'Which city? *now*', fieldsFor(text))).toBe('The app maps asks (this goes to maps): Which city? *now*\nTo answer in words, reply to this message or start with "answer:". Or skip.');
  });
});

describe('two questions at once', () => {
  beforeEach(() => endQuestions(null, 'test reset'));

  it('in one chat, the first reply answers the first question only, and the second is asked after', async () => {
    const first = ask('t8', 'telegram', text, 'maps', 'Where?');
    const second = ask('t8', 'telegram', text, 'shop', 'Which shop?');
    expect(second.sent).toEqual([]);
    expect(replyInChat('t8', 'telegram', 'answer: Sydney')).toMatchObject({ kind: 'answered' });
    expect(await first.outcome).toEqual({ action: 'accept', content: { city: 'Sydney' } });
    expect(second.sent).toEqual(['The app shop asks (this goes to shop): Which shop?\nTo answer in words, reply to this message or start with "answer:". Or skip.']);
    expect(replyInChat('t8', 'telegram', 'answer: Main Street')).toMatchObject({ kind: 'answered' });
    expect(await second.outcome).toEqual({ action: 'accept', content: { city: 'Main Street' } });
  });

  it('in two chats, each question gets the reply of its own chat', async () => {
    const tg = ask('t9', 'telegram', text, 'maps');
    const wa = ask('t9', 'whatsapp', text, 'shop');
    expect(replyInChat('t9', 'whatsapp', 'answer: Bondi')).toMatchObject({ kind: 'answered' });
    expect(await wa.outcome).toEqual({ action: 'accept', content: { city: 'Bondi' } });
    expect(openQuestions('t9', 'telegram')).toBe(1);
    expect(replyInChat('t9', 'telegram', 'answer: Manly')).toMatchObject({ kind: 'answered' });
    expect(await tg.outcome).toEqual({ action: 'accept', content: { city: 'Manly' } });
  });

  it('a call that ends cancels its question, and the next one is asked', async () => {
    const controller = new AbortController();
    const sent: string[] = [];
    const first = askInChat({ ticId: 't10', channel: 'telegram', server: 'maps', message: 'Where?', fields: fieldsFor(text), signal: controller.signal }, async (t) => (sent.push(t), true));
    const second = ask('t10', 'telegram', text, 'shop', 'Which shop?');
    controller.abort();
    expect(await first).toEqual({ action: 'cancel' });
    expect(second.sent).toHaveLength(1);
    expect(replyInChat('t10', 'telegram', 'answer: Bondi')).toMatchObject({ kind: 'answered' });
    expect(await second.outcome).toEqual({ action: 'accept', content: { city: 'Bondi' } });
  });

  it('a restart ends every open question once, and tells the chat in plain words', async () => {
    const one = ask('t11', 'telegram', text);
    const two2 = ask('t11', 'telegram', text, 'shop');
    expect(endQuestions(null, 'Codoptic restarted')).toBe(2);
    expect(await one.outcome).toEqual({ action: 'cancel' });
    expect(await two2.outcome).toEqual({ action: 'cancel' });
    expect(openQuestions()).toBe(0);
    expect(replyInChat('t11', 'telegram', 'late')).toEqual({ kind: 'none' });
  });
});

/** A seeded generator, so a failing run can be replayed with its seed. */
const rng = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

describe('seeded random mixes of questions, ordinary messages, skip, stop and restarts', () => {
  beforeEach(() => endQuestions(null, 'test reset'));

  it('each question resolves exactly once, and never takes another question’s answer', async () => {
    const schemas = [yesno, choice, number, text];
    const messages = ['yes', 'no', '1', '2', '3', 'large', 'skip', 'stop', 'hello there', '', 'what?', 'Sydney'];
    let resolved = 0;
    let asked = 0;
    for (let seed = 1; seed <= 120; seed++) {
      const next = rng(seed);
      const pending: Array<{ outcome: Promise<QuestionOutcome>; settled: boolean; id: number }> = [];
      const counts = new Map<number, number>();
      const tracked = (id: number, promise: Promise<QuestionOutcome>) => {
        pending.push({ outcome: promise, settled: false, id });
        void promise.then(() => counts.set(id, (counts.get(id) ?? 0) + 1));
      };
      const ticId = `seed${seed}`;
      const channels: Array<'telegram' | 'whatsapp'> = ['telegram', 'whatsapp'];
      for (let step = 0; step < 30; step++) {
        const roll = next();
        if (roll < 0.3) {
          const schema = schemas[Math.floor(next() * schemas.length)];
          const channel = channels[Math.floor(next() * channels.length)] as 'telegram' | 'whatsapp';
          const result = ask(ticId, channel, schema, `s${asked}`, `q${asked}`);
          tracked(asked++, result.outcome);
        } else if (roll < 0.85) {
          const channel = channels[Math.floor(next() * channels.length)] as 'telegram' | 'whatsapp';
          replyInChat(ticId, channel, messages[Math.floor(next() * messages.length)] as string);
        } else if (roll < 0.9) {
          endQuestions(ticId, 'the call ended');
        } else if (roll < 0.95) {
          endQuestions(null, 'Codoptic restarted');
        } else {
          // Let the event loop run, so settled questions are counted.
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      }
      endQuestions(null, 'Codoptic restarted');
      await Promise.all(pending.map((item) => item.outcome));
      await new Promise((resolve) => setTimeout(resolve, 0));
      for (const item of pending) {
        expect(counts.get(item.id), `seed ${seed} question ${item.id}`).toBe(1);
        resolved += 1;
      }
      expect(openQuestions(ticId), `seed ${seed}`).toBe(0);
    }
    expect(resolved).toBeGreaterThan(200);
  });
});
