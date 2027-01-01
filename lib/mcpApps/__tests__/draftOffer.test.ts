// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { chatDraftListener, offerDraft } from '../draftOffer';

// A chat's message box as the Code Space panel keeps it: a value it can read and write.
function chatWith(start: string) {
  let box = start;
  const chat = document.createElement('div');
  chat.addEventListener('codoptic:draft', chatDraftListener(() => box, (next) => { box = next; }));
  return { chat, box: () => box, type: (next: string) => { box = next; } };
}

it('an app card puts its text on a new line and can take it back, when the person has not changed the box since', () => {
  const chat = chatWith('Look at this');
  const undo = offerDraft(chat.chat, 'Plan: 3 tasks');
  expect(chat.box()).toBe('Look at this\nPlan: 3 tasks');
  expect(undo?.()).toBe(true);
  expect(chat.box()).toBe('Look at this');
});

it('the undo leaves the box alone when the person has typed since', () => {
  const chat = chatWith('');
  const undo = offerDraft(chat.chat, 'Plan: 3 tasks');
  chat.type('Plan: 3 tasks and more');
  expect(undo?.()).toBe(false);
  expect(chat.box()).toBe('Plan: 3 tasks and more');
});

it('never cuts what the person already wrote, and caps what one card adds', () => {
  const long = 'x'.repeat(9_000);
  const chat = chatWith(long);
  const undo = offerDraft(chat.chat, 'y'.repeat(9_000));
  expect(chat.box()).toBe(`${long}\n${'y'.repeat(4_000)}`);
  expect(undo?.()).toBe(true);
  expect(chat.box()).toBe(long);
});
