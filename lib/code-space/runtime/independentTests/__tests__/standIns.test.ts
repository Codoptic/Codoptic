import { describe, expect, it } from 'vitest';
import { ownWording, standsIn } from '../standIns';

// The first three are from complaints about code that was right (2 January 2027).
describe('what a probe puts in place of something real', () => {
  it.each([
    ['a client with a method', "const client = {\n  async runToolLoop() {\n    runs += 1;\n    return toolResult;\n  },\n};\nawait runChatTurn(payload, { client });", ['runToolLoop']],
    ['an option that is a function', "const options = { client: {}, callModel: async () => JSON.stringify({ id: 'q1' }) };", ['callModel']],
    ['a function handed over by its name', "const callModel = async ({ model }) => JSON.stringify({ ok: model === 'a' });\nconst verdict = await verify({ client, fallback: { ok: true }, callModel });", ['callModel']],
    ['a mock by name', "const mockClient = makeClient();\nawait run({ client: mockClient });", ['mockClient']],
    ['a Python mock', "client = MagicMock()\nrun(client, now=lambda: 5)", ['MagicMock', 'now']],
    ['a Go fake', 'type fakeStore struct{}\n', ['fakeStore']],
  ])('is found in %s', (_, code, names) => {
    expect(standsIn(code)).toEqual(names);
  });

  it.each([
    ['plain values', "it('probe', async () => {\n  await show(() => ({ passed: 4, result: double(4) }));\n});"],
    ['a callback the call takes', "it('probe', async () => {\n  let n = 0;\n  await show(async () => ({ result: await retry(async () => { n += 1; throw new Error('x'); }, 3) }));\n});"],
    ['a helper of its own', "const half = (n) => n / 2;\nawait show(() => ({ result: half(double(4)), passed: 4 }));"],
    ['a list worked through', "const turns = session.turns.map((t) => ({ role: t.role }));\nfor (const t of turns) { if (t.role) { out.push(t); } }"],
    ['words in a text or a comment', "// a mock: none\nshow(() => say('mockery(x) { }'));"],
  ])('is not found in %s', (_, code) => {
    expect(standsIn(code)).toEqual([]);
  });
});

describe('wording a probe looks for that nobody asked for', () => {
  const asked = 'The card says that each part is a whole mark 0 to 9, has equal weight, and ends with "Practice only.".';
  it('is a phrase that is in neither the document nor the input', () => {
    expect(ownWording("show(() => ({ a: card.includes('whole marks 0 to 9'), b: card.includes('equal weight'), c: card.includes('Practice only.') }))", asked)).toEqual(['whole marks 0 to 9']);
  });
  it('is not a single word, nor a text the probe gave itself', () => {
    expect(ownWording("const t = 'hello big world';\nshow(() => ({ a: say(t).includes('hello big world'), b: say(t).includes('mark') }))", asked)).toEqual([]);
  });
});
