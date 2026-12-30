import { describe, expect, it, vi } from 'vitest';
import { blankAgent, type AgentFile } from '../agents/agentFile';
import { keywordsOf, noJudge, rehearse, type Judge, type RehearsalRunner, type RehearsalTool } from '../agents/rehearsal';

const agent = (over: Partial<AgentFile> = {}): AgentFile => blankAgent({
  name: 'Reminder sender',
  purpose: 'Sends a reminder for each unpaid invoice.',
  instructions: 'Find unpaid invoices. Send one reminder each.',
  tools: ['invoices.list', 'mail.send'],
  sendsTo: ['sam@example.com'],
  limits: { minutes: 5, steps: 10, sendsPerDay: 5 },
  examples: [
    { input: 'Two unpaid invoices', expected: 'Two reminders drafted for Sam' },
    { input: 'No unpaid invoices', expected: 'No reminders needed' },
  ],
  ...over,
});

/** The fixed check these tests use: half the expected words must appear in the result. Tests only; the app asks the model. */
const keyword: Judge = (expected, output) => {
  const words = keywordsOf(expected);
  if (!words.length) return { passed: output.trim().length > 0, why: 'no words' };
  const found = words.filter((word) => output.toLowerCase().includes(word)).length;
  return { passed: found / words.length >= 0.5, why: `${found} of ${words.length} expected words appear in the result.` };
};

describe('try it: a rehearsal', () => {
  it('never calls a sending tool, and shows the send as would do', async () => {
    const send = vi.fn(async () => 'sent');
    const list = vi.fn(async () => 'Invoice 42 for Sam, unpaid');
    const tools: RehearsalTool[] = [
      { name: 'invoices.list', kind: 'read', run: list },
      { name: 'mail.send', kind: 'send', run: send },
    ];
    const runner: RehearsalRunner = async (example, call) => {
      const found = await call('invoices.list', {});
      if (example.input === 'Two unpaid invoices') {
        await call('mail.send', { to: ['sam@example.com'], body: 'Please pay' });
        return 'Two reminders drafted for Sam';
      }
      return `No reminders needed (${found.length > 0 ? 'checked' : 'none'})`;
    };
    const report = await rehearse(agent(), tools, runner, keyword);
    expect(send).not.toHaveBeenCalled();
    expect(list).toHaveBeenCalled();
    const sendStep = report.results[0]?.steps.find((step) => step.tool === 'mail.send');
    expect(sendStep).toEqual({ tool: 'mail.send', kind: 'send', mode: 'would do', text: 'mail.send to sam@example.com' });
    expect(report.passed).toBe(2);
  });

  it('reports a failed example and suggests a change', async () => {
    const report = await rehearse(agent(), [], async (example) => (example.input === 'No unpaid invoices' ? 'Something else entirely' : 'Two reminders drafted for Sam'), keyword);
    expect(report.passed).toBe(1);
    expect(report.suggestion).toMatch(/No unpaid invoices/);
  });

  it('refuses a tool the agent was not given, and records the refusal', async () => {
    const report = await rehearse(agent(), [], async (_example, call) => call('shell.run', { cmd: 'rm -rf x' }), keyword);
    expect(report.results[0]?.steps[0]).toMatchObject({ tool: 'shell.run', mode: 'would do' });
    expect(report.results[0]?.output).toMatch(/Refused/);
  });

  it('counts a run that throws as a failed example, not a crash', async () => {
    const report = await rehearse(agent(), [], async () => { throw new Error('model offline'); }, keyword);
    expect(report.passed).toBe(0);
    expect(report.results[0]?.why).toMatch(/model offline/);
  });
});

describe('try it: no check is run unless one is given', () => {
  it('without a judge, an example is never passed on words alone', async () => {
    const report = await rehearse(agent(), [], async () => 'Two reminders drafted for Sam, all good', noJudge);
    expect(report.passed).toBe(0);
    expect(report.results[0]?.why).toMatch(/No check was run/);
  });
});
