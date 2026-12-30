import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sent = vi.hoisted(() => ({ mail: [] as Array<{ subject: string; text: string; html?: string }>, ntfy: [] as Array<{ title: string; message: string; actions?: Array<{ label: string; url: string; body: string }> }>, mac: [] as string[], macText: [] as string[] }));
vi.mock('../channels', () => ({
  sendEmail: async (_s: unknown, _k: unknown, mail: { subject: string; text: string }) => void sent.mail.push(mail),
  sendNtfy: async (_s: unknown, _k: unknown, message: { title: string; message: string }) => void sent.ntfy.push(message),
  notifyMac: async (title: string, text?: string) => void (sent.mac.push(title), sent.macText.push(text ?? '')),
}));
const started = vi.hoisted(() => [] as Array<{ sessionId: string; apiKey: string; messages: Array<{ role: string; content: string }> }>);
const settled = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/code-space/runtime/agentRuntime', () => ({
  AgentRuntime: class {
    async run(request: (typeof started)[number], emit: (event: unknown) => void) {
      started.push(request);
      emit({ type: 'structured_event', event: { type: 'run.created', runId: 'next' } });
    }
    async resumeValidation(request: { decision: string }, emit: (event: unknown) => void) {
      settled.push(request.decision);
      emit({ type: 'structured_event', event: { type: 'run.created', runId: 'r9', sequence: 7 } });
      emit(request.decision === 'confirm' ? { type: 'file_applied' } : { type: 'text_delta', delta: 'Dropped the proposed changes.' });
    }
  },
}));
vi.mock('../mailbox', () => ({ ReplyWatcher: class { problem = null; wake = async () => {}; stop = () => {}; } }));

import { getParkedToolCall, parkToolCall, resetPendingApprovals, waitForApproval } from '@/lib/code-space/runtime/pendingToolApproval';
import { clearRunAbort, registerRunAbort } from '@/lib/code-space/runtime/runAbortRegistry';
import { savePendingValidation } from '@/lib/code-space/runtime/pendingValidation';
import { RunRecorder, type RunIndexRecord } from '@/lib/code-space/runtime/runIndex';
import { sendRunSignal } from '@/lib/code-space/runtime/runSignals';
import { clearSteerQueue, peekSteerQueue } from '@/lib/code-space/runtime/steerQueue';
import { openReplyCode, openReplyCodes, replyCodesSaved, resetReplyCodes, restoreReplyCodes, soleReplyCode } from '../replies';
import { renameConversation } from '@/lib/code-space/runtime/conversationList';
import { STUCK_MS, alertFor, answerFromPhone, applyReply, composeAlert, startAlerts } from '../service';
import { mailMessage, ntfyMessage } from '../message';
import { parseNtfyReply, NtfyReplies } from '../ntfyReplies';
import { continueSession, listAwayRuns, readContinuation, saveContinuation } from '@/lib/code-space/runtime/sessionContinuation';
import { AgentRuntimeRequestSchema } from '@/lib/code-space/runtime/run/schemas';
import { AlertSettingsSchema, alertSettingsView, mailAccount, readAlertSecrets, readAlertSettings, saveAlertSettings } from '../settings';

const run = (over: Partial<RunIndexRecord> = {}): RunIndexRecord => ({
  version: 1, runId: 'r1', sessionId: 's', projectRoot: '/p', projectName: 'demo', title: 'Fix it', mode: 'code', state: 'working', startedAt: 0, updatedAt: 0, tokens: 0, turns: 0, pid: 1, ...over,
});
const park = (input: Record<string, unknown> = { command: 'rm -rf build' }) => parkToolCall({ toolCallId: 'c1', runId: 'r1', name: 'run_command', input, createdAt: Date.now() });

let dir = '';
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'alerts-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
  for (const [name, value] of Object.entries({ SMTP_HOST: 'smtp.example.com', SMTP_USER: 'box@example.com', SMTP_PASSWORD: 'x' })) vi.stubEnv(name, value);
  sent.mail.length = sent.ntfy.length = sent.mac.length = sent.macText.length = started.length = 0;
  resetPendingApprovals();
  resetReplyCodes();
  registerRunAbort('r1');
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  clearRunAbort('r1');
  clearSteerQueue('r1');
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('a reply', () => {
  it('approves the one request its code was made for, once', async () => {
    park();
    const answer = waitForApproval('c1');
    const code = openReplyCode({ kind: 'run', runId: 'r1', toolCallId: 'c1' });
    expect(await applyReply({ code, text: 'APPROVE' })).toMatch(/approved, once/);
    await expect(answer).resolves.toBe('approved');
    park();
    expect(await applyReply({ code, text: 'APPROVE' })).toBeNull();
    expect(getParkedToolCall('c1')).toBeDefined();
  });

  it('does nothing when it could not be shown to come from the person, and keeps the code for the real one', async () => {
    park();
    const code = openReplyCode({ kind: 'run', runId: 'r1', toolCallId: 'c1' });
    expect(await applyReply({ code, text: null })).toMatch(/ignored/);
    expect(getParkedToolCall('c1')).toBeDefined();
    expect(openReplyCodes()).toEqual([code]);
  });

  it('asks again when the answer is unclear', async () => {
    park();
    const code = openReplyCode({ kind: 'run', runId: 'r1', toolCallId: 'c1' });
    expect(await applyReply({ code, text: 'approve\nonly the first' })).toMatch(/Nothing was changed/);
    expect(getParkedToolCall('c1')).toBeDefined();
    expect(openReplyCodes()).toEqual([code]);
  });

  it('declines the request and passes any other words to the run', async () => {
    park();
    const answer = waitForApproval('c1');
    const code = openReplyCode({ kind: 'run', runId: 'r1', toolCallId: 'c1' });
    expect(await applyReply({ code, text: 'Approve only after the tests pass' })).toMatch(/instruction was sent.*declined/);
    await expect(answer).resolves.toBe('rejected');
    expect(peekSteerQueue('r1').map((item) => item.text)).toEqual(['Approve only after the tests pass']);
  });

  it('stops the run', async () => {
    const signal = registerRunAbort('r1').signal;
    expect(await applyReply({ code: openReplyCode({ kind: 'run', runId: 'r1' }), text: 'stop' })).toBe('The work was stopped.');
    expect(signal.aborted).toBe(true);
  });

  it('changes nothing once the run has ended or the request was answered elsewhere', async () => {
    const answered = openReplyCode({ kind: 'run', runId: 'r1', toolCallId: 'gone' });
    expect(await applyReply({ code: answered, text: 'APPROVE' })).toMatch(/no longer waiting/);
    const ended = openReplyCode({ kind: 'run', runId: 'r1', toolCallId: 'c1' });
    clearRunAbort('r1');
    expect(await applyReply({ code: ended, text: 'APPROVE' })).toMatch(/already ended/);
  });
});

describe('a word from the phone', () => {
  it('takes a word with no code for the one request waiting, once it was shown', async () => {
    park();
    const answer = waitForApproval('c1');
    openReplyCode({ kind: 'run', runId: 'r1', toolCallId: 'c1' });
    await answerFromPhone({ code: null, text: 'APPROVE', sentAt: Date.now() });
    await expect(answer).resolves.toBe('approved');
  });

  it('never applies a word with no code to a review of changes, which stays open', async () => {
    const code = openReplyCode({ kind: 'review', runId: 'r1', sessionId: 's' });
    await answerFromPhone({ code: null, text: 'KEEP', sentAt: Date.now() });
    expect(openReplyCodes()).toEqual([code]);
    expect(sent.ntfy.at(-1)?.title).toMatch(/Nothing was changed/);
  });

  it('does nothing with a replayed word sent before its request was shown, with or without the code', async () => {
    park();
    const answer = waitForApproval('c1');
    const code = openReplyCode({ kind: 'run', runId: 'r1', toolCallId: 'c1' });
    const earlier = Date.now() - 5 * 60_000;
    await answerFromPhone({ code: null, text: 'APPROVE', sentAt: earlier });
    await answerFromPhone({ code, text: 'APPROVE', sentAt: earlier });
    expect(getParkedToolCall('c1')).toBeDefined();
    expect(openReplyCodes()).toEqual([code]);
    await answerFromPhone({ code, text: 'APPROVE', sentAt: Date.now() });
    await expect(answer).resolves.toBe('approved');
  });

  it('asks which conversation when several are open and no code is given, and applies nothing', async () => {
    park();
    const first = openReplyCode({ kind: 'run', runId: 'r1', toolCallId: 'c1' });
    openReplyCode({ kind: 'followUp', runId: 'r2', sessionId: 's2' });
    await answerFromPhone({ code: null, text: 'APPROVE', sentAt: Date.now() });
    expect(getParkedToolCall('c1')).toBeDefined();
    expect(openReplyCodes()).toContain(first);
    expect(sent.ntfy.at(-1)?.title).toBe('Who is this for?');
  });
});

describe('what is worth an alert', () => {
  const settings = { minRunMinutes: 2 };
  it('tells about waiting, blocked and longer finished runs only', () => {
    expect(alertFor({ run: run({ state: 'waiting' }), before: 'working' }, settings)?.event).toBe('needsYou');
    expect(alertFor({ run: run({ state: 'blocked' }), before: 'working' }, settings)?.event).toBe('stuck');
    expect(alertFor({ run: run({ state: 'done', endedAt: 121_000 }), before: 'working' }, settings)?.event).toBe('finished');
    expect(alertFor({ run: run({ state: 'done', endedAt: 60_000 }), before: 'working' }, settings)).toBeNull();
    expect(alertFor({ run: run({ state: 'stopped', endedAt: 999_000 }), before: 'working' }, settings)).toBeNull();
    expect(alertFor({ run: run({ state: 'done', endedAt: 999_000, comparisonId: 'x' }), before: 'working' }, settings)).toBeNull();
  });

  it('shows what would run without secrets, and offers answers only with a code', async () => {
    const call = { toolCallId: 'c1', runId: 'r1', name: 'run_command', input: { command: 'curl -H "Authorization: Bearer sk-abcdefghijklmnopqrstuvwxyz123456" https://x.test' }, createdAt: 0 };
    const { message, target } = await composeAlert({ event: 'needsYou', run: run({ state: 'waiting' }), call });
    expect(target).toMatchObject({ kind: 'run', toolCallId: 'c1' });
    const mail = mailMessage(message, { code: 'AAAA-BBBB-CCCC-DDDD', address: 'box@example.com' });
    expect(mail.subject).toBe('May the agent do this? (demo) [Codoptic AAAA-BBBB-CCCC-DDDD]');
    const phone = ntfyMessage(message, { code: 'AAAA-BBBB-CCCC-DDDD', url: 'https://ntfy.test/r' });
    for (const text of [mail.text, mail.html, phone.message]) {
      expect(text).toContain('https://x.test');
      expect(text).not.toContain('sk-abcdef');
    }
    expect(phone.actions?.map((action) => ('body' in action ? action.body : null))).toEqual(['AAAA-BBBB-CCCC-DDDD APPROVE', 'AAAA-BBBB-CCCC-DDDD DECLINE', 'AAAA-BBBB-CCCC-DDDD STOP']);
    expect(ntfyMessage(message).actions).toBeUndefined();
    // Answers from ntfy are off, and the phone can open Codoptic: one link there, and nothing that posts an answer.
    expect(ntfyMessage({ ...message, open: 'https://mac.test/phone?run=r1' }).actions).toEqual([{ action: 'view', label: 'Open to answer', url: 'https://mac.test/phone?run=r1', clear: true }]);
    expect(mailMessage(message).html).not.toContain('mailto:');
  });

  it('shows a command as it will run, with what goes with it in words and without secrets', async () => {
    const call = { toolCallId: 'c1', runId: 'r1', name: 'run_command', input: { command: 'npm test -- --token=sk-abcdefghijklmnopqrstuvwxyz123456', timeoutMs: 600000, env: { A: '1' } }, createdAt: 0 };
    const { message } = await composeAlert({ event: 'needsYou', run: run({ state: 'waiting' }), call });
    expect(message.detail).toMatch(/^npm test/);
    expect(message.detail).toContain('Stops after: 10 min');
    expect(message.detail).toContain('env: {"A":"1"}');
    expect(message.detail).not.toContain('sk-abcdef');
  });

  it('never lets a run write markup into the email, and keeps a phone message within the limit', () => {
    const message = { headline: 'x', project: '<img src=x>', task: '"><script>', body: 'é'.repeat(9_000), choices: [{ label: '<b>', say: '1', tone: 'plain' as const }], urgent: true };
    const { html } = mailMessage(message, { code: 'AAAA-BBBB-CCCC-DDDD', address: 'a@b.test' });
    expect(html).not.toMatch(/<img|<script|<b>/);
    expect(Buffer.byteLength(ntfyMessage(message).message)).toBeLessThan(4_096);
  });
});

describe('sending', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
  const on = AlertSettingsSchema.parse({ delaySeconds: 0, email: { enabled: true, to: 'me@example.com' }, ntfy: { enabled: true, topic: 'a-topic-of-at-least-24-letters' } });

  it('sends a request by email and to the phone with one code, so the first answer counts', async () => {
    await saveAlertSettings(on);
    startAlerts();
    park();
    sendRunSignal({ run: run({ state: 'waiting' }), before: 'working', toolCallId: 'c1' });
    await vi.waitFor(() => expect(sent.mail).toHaveLength(1));
    const [code] = openReplyCodes();
    expect(openReplyCodes()).toHaveLength(1);
    expect(sent.mail[0]!.subject).toContain(code);
    expect(sent.ntfy[0]!.actions![0]).toMatchObject({ label: 'Approve', body: `${code} APPROVE` });
    expect(sent.ntfy[0]!.actions!.map((action) => action.label)).toEqual(['Approve', 'Decline', 'Stop']);
    expect(sent.ntfy[0]!.message).toContain('For Other, tap this message and write.');
    expect((sent.mail[0] as unknown as { html: string }).html).toMatch(/Approve<[\s\S]*Decline<[\s\S]*Stop<[\s\S]*>Other</);
    expect(sent.ntfy[0]!.message).toContain('rm -rf build');
    expect(sent.mac).toEqual(['Codoptic needs you']);
  });

  it('puts questions one at a time and starts the run again with every answer', async () => {
    await saveAlertSettings(on);
    startAlerts();
    clearRunAbort('r1');
    const request = AgentRuntimeRequestSchema.parse({ sessionId: 's', projectRoot: '/p', projectName: 'demo', messages: [{ role: 'user', content: 'Build it' }] });
    await saveContinuation('r1', request, [
      { id: 'q1', question: 'Which database?', choices: [], options: [{ label: 'SQLite', recommended: true }, { label: 'Postgres' }] },
      { id: 'q2', question: 'Which colour?', choices: ['Red', 'Blue'] },
    ]);
    sendRunSignal({ run: run({ state: 'waiting' }), before: 'working' });
    await vi.waitFor(() => expect(sent.ntfy).toHaveLength(1));
    expect(sent.ntfy[0]).toMatchObject({ title: 'Question 1 of 2: demo' });
    expect(sent.ntfy[0]!.message).toContain('1. SQLite (suggested)');
    const first = openReplyCodes()[0]!;
    expect(await applyReply({ code: first, text: '7' })).toMatch(/numbered 1 to 2/);
    expect(openReplyCodes()).toEqual([first]);
    // Which question comes next is read from the run's own record.
    const recorder = new RunRecorder({ runId: 'r1', sessionId: 's', projectRoot: '/p', projectName: 'demo', mode: 'code', request: 'Build it' });
    recorder.record.state = 'waiting';
    await recorder.close(false);
    expect(await applyReply({ code: first, text: '2' })).toBe('');
    await vi.waitFor(() => expect(sent.ntfy.at(-1)).toMatchObject({ title: 'Question 2 of 2: demo' }));
    expect(started).toHaveLength(0);
    expect(await applyReply({ code: openReplyCodes()[0]!, text: 'Something green' })).toMatch(/carrying on/);
    expect(started[0]!.messages.at(-1)!.content).toBe('Plan clarification answers:\n\n1. Which database?\nAnswer: Postgres\n2. Which colour?\nAnswer: Other: Something green');
    expect(await readContinuation('s', 'r1')).toBeNull();
  });

  it('goes on from a finished run with what the person writes, once, and never after a newer run', async () => {
    const request = AgentRuntimeRequestSchema.parse({ sessionId: 's', projectRoot: '/p', projectName: 'demo', apiKey: 'secret-key', providerId: 'local', messages: [{ role: 'user', content: 'Build it' }] });
    await saveContinuation('r1', request);
    expect(JSON.stringify(await readContinuation('s', 'r1'))).not.toContain('secret-key');
    const code = openReplyCode({ kind: 'followUp', runId: 'r1', sessionId: 's' });
    expect(await applyReply({ code, text: 'Now add tests' })).toMatch(/started/);
    expect(started[0]!.messages.map((message) => message.content)).toEqual(['Build it', 'Now add tests']);
    expect(await applyReply({ code, text: 'Again' })).toBeNull();
    await saveContinuation('r2', request);
    expect(await continueSession('s', 'r1', 'late')).toMatchObject({ ok: false, reason: 'gone' });
    expect(started).toHaveLength(1);
  });

  it('still takes an answer after a restart, but never an approval, and tells the page which run it started', async () => {
    const request = AgentRuntimeRequestSchema.parse({ sessionId: 's', projectRoot: '/p', projectName: 'demo', messages: [{ role: 'user', content: 'Build it' }] });
    await saveContinuation('r1', request);
    const code = openReplyCode({ kind: 'followUp', runId: 'r1', sessionId: 's' });
    openReplyCode({ kind: 'run', runId: 'r1', toolCallId: 'c1' });
    await replyCodesSaved();
    resetReplyCodes();
    expect(await restoreReplyCodes()).toMatchObject({ count: 1 });
    expect(openReplyCodes()).toEqual([code]);
    expect(await applyReply({ code, text: 'Now add tests' })).toMatch(/started/);
    await vi.waitFor(async () => expect(await listAwayRuns()).toMatchObject([{ sessionId: 's', fromRunId: 'r1', text: 'Now add tests' }]));
    await replyCodesSaved();
    resetReplyCodes();
    expect(await restoreReplyCodes()).toMatchObject({ count: 0 });
  });

  it('keeps what can be continued when the run could not start', async () => {
    const request = AgentRuntimeRequestSchema.parse({ sessionId: 's', projectRoot: '/p', projectName: 'demo', messages: [{ role: 'user', content: 'Build it' }] });
    await saveContinuation('r1', request);
    expect(await continueSession('s', 'r1', 'go', async (_request, emit) => emit({ type: 'agent_error', message: 'The project is busy.', recoverable: true }))).toMatchObject({ ok: false, message: 'The project is busy.' });
    expect(await readContinuation('s', 'r1')).not.toBeNull();
  });

  it('sends nothing for a request answered before the wait is over', async () => {
    await saveAlertSettings({ ...on, delaySeconds: 0, mac: { ...on.mac, enabled: false } });
    startAlerts();
    park();
    const call = getParkedToolCall('c1');
    expect(call).toBeDefined();
    sendRunSignal({ run: run({ state: 'waiting' }), before: 'working', toolCallId: 'c1' });
    resetPendingApprovals();
    await settle();
    expect(sent.mail).toHaveLength(0);
  });

  it('says once that a run is still going after half an hour, with a way to stop it, and nothing when it ended before', async () => {
    expect(on.email.events.stillGoing).toBe(false);
    await saveAlertSettings({ ...on, email: { ...on.email, events: { ...on.email.events, stillGoing: true } } });
    startAlerts();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const now = Date.now();
    for (const runId of ['long', 'short']) sendRunSignal({ run: run({ runId, state: 'working', startedAt: now }), before: 'working' });
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(2));
    // Waiting and going on again does not start the half hour anew.
    sendRunSignal({ run: run({ runId: 'long', state: 'working', startedAt: now }), before: 'waiting' });
    sendRunSignal({ run: run({ runId: 'short', state: 'stopped', startedAt: now }), before: 'working' });
    await vi.advanceTimersByTimeAsync(31 * 60_000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(sent.mail).toHaveLength(1));
    expect(JSON.stringify(sent.mail[0])).toContain('Still working');
    expect(sent.mac).toEqual([]);
  });

  it('calls a run stuck only after the model has been silent for the full time', async () => {
    await saveAlertSettings(on);
    startAlerts();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const timers = vi.spyOn(globalThis, 'setTimeout');
    sendRunSignal({ run: run({ runId: 'r2', state: 'blocked' }), before: 'working' });
    sendRunSignal({ run: run({ runId: 'r3', state: 'blocked' }), before: 'working' });
    // The three alerts of each run. Another timer in the process, as on a slow machine, is not one of them.
    await vi.waitFor(() => expect(timers.mock.calls.filter(([, ms]) => (ms ?? 0) >= STUCK_MS)).toHaveLength(6));
    timers.mockRestore();
    sendRunSignal({ run: run({ runId: 'r3', state: 'working' }), before: 'blocked' });
    await vi.advanceTimersByTimeAsync(STUCK_MS - 1_000);
    expect(sent.mac).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(sent.mail).toHaveLength(1));
    expect(sent.mac).toEqual(['Codoptic is stuck']);
  });
});

describe('answers from the phone', () => {
  it('reads a button and plain words', () => {
    expect(parseNtfyReply('AAAA-BBBB-CCCC-DDDD APPROVE', 5)).toEqual({ code: 'AAAA-BBBB-CCCC-DDDD', text: 'APPROVE', sentAt: 5 });
    expect(parseNtfyReply('use the second one')).toEqual({ code: null, text: 'use the second one', sentAt: 0 });
  });

  it('answers the one thing waiting, and guesses at nothing when two are', () => {
    openReplyCode({ kind: 'followUp', runId: 'old', sessionId: 'x' });
    const waiting = openReplyCode({ kind: 'question', runId: 'a', waiting: true });
    expect(soleReplyCode()).toBe(waiting);
    openReplyCode({ kind: 'run', runId: 'b', waiting: true });
    expect(soleReplyCode()).toBeNull();
  });

  it('takes each message once and goes on after a dropped connection', async () => {
    const code = openReplyCode({ kind: 'run', runId: 'r1' });
    const asked: string[] = [];
    const heard: string[] = [];
    const listener = new NtfyReplies({
      source: async () => ({ server: 'https://ntfy.test', topic: 'answers' }),
      onReply: async ({ text }) => {
        heard.push(text);
        resetReplyCodes();
      },
      fetch: (async (url: string) => {
        asked.push(url);
        return new Response(`{"event":"open"}\n{"id":"m1","event":"message","message":"${code} STOP"}\n`);
      }) as unknown as typeof fetch,
    });
    listener.wake();
    await vi.waitFor(() => expect(heard).toEqual(['STOP']));
    expect(asked[0]).toMatch(/answers\/json\?since=\d+$/);
    listener.stop();
  });
});

describe('settings', () => {
  it('keeps the ntfy topics with the secrets, because whoever reads one can answer', async () => {
    await saveAlertSettings(AlertSettingsSchema.parse({ ntfy: { enabled: true, topic: 'my-private-alert-topic-2026' } }));
    expect(await readFile(path.join(dir, 'alerts', 'settings.json'), 'utf8')).not.toContain('my-private-alert-topic-2026');
    expect((await readAlertSettings()).ntfy.topic).toBe('my-private-alert-topic-2026');
    const first = (await readAlertSecrets()).ntfyReplyTopic!;
    expect(first).toMatch(/^codoptic-reply-[0-9a-f]{32}$/);
    await saveAlertSettings(AlertSettingsSchema.parse({ ntfy: { enabled: true, topic: 'other-private-alert-topic-2026' } }));
    expect((await readAlertSecrets()).ntfyReplyTopic).not.toBe(first);
  });

  it('keeps both secrets when two saves run at the same time', async () => {
    await Promise.all([saveAlertSettings(AlertSettingsSchema.parse({}), { smtpPassword: 'pw-one' }), saveAlertSettings(AlertSettingsSchema.parse({}), { ntfyToken: 'tok-two' })]);
    expect(await readAlertSecrets()).toMatchObject({ smtpPassword: 'pw-one', ntfyToken: 'tok-two' });
  });

  it('does not read a settings or secrets file that is far too large', async () => {
    await saveAlertSettings(AlertSettingsSchema.parse({}), { smtpPassword: 'pw' });
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path.join(dir, 'alerts', 'secrets.json'), JSON.stringify({ smtpPassword: 'pw', pad: 'x'.repeat(300 * 1024) }));
    expect(await readAlertSecrets()).toEqual({});
  });

  it('does not use a short alert topic saved before the rule', async () => {
    await saveAlertSettings(AlertSettingsSchema.parse({}));
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path.join(dir, 'alerts', 'secrets.json'), JSON.stringify({ ntfyTopic: 'short' }));
    expect((await readAlertSettings()).ntfy.topic).toBe('');
  });

  it('keeps secrets in their own private file, out of what the page sees, and never sends one to a new server', async () => {
    const own = AlertSettingsSchema.parse({ email: { server: { host: 'smtp.a.test', user: 'u' } } });
    await saveAlertSettings(own, { smtpPassword: 'hunter2', ntfyToken: 'tok' });
    expect((await stat(path.join(dir, 'alerts', 'secrets.json'))).mode & 0o777).toBe(0o600);
    expect(await readFile(path.join(dir, 'alerts', 'settings.json'), 'utf8')).not.toContain('hunter2');
    const view = await alertSettingsView();
    expect(JSON.stringify(view)).not.toMatch(/hunter2|"tok"/);
    expect(view.has).toEqual({ smtpPassword: true, ntfyToken: true });
    expect(mailAccount(own, await readAlertSecrets(), {})?.imapHost).toBe('imap.a.test');

    await saveAlertSettings({ ...own, email: { ...own.email, server: { ...own.email.server, host: 'smtp.evil.test' } } });
    expect((await readAlertSecrets()).smtpPassword).toBeUndefined();
    await saveAlertSettings({ ...own, ntfy: { ...own.ntfy, server: 'https://evil.test' } });
    expect((await readAlertSecrets()).ntfyToken).toBeUndefined();
  });

  it('refuses unsafe values and falls back to the defaults for a damaged file', async () => {
    expect(AlertSettingsSchema.safeParse({ ntfy: { server: 'http://ntfy.sh' } }).success).toBe(false);
    expect(AlertSettingsSchema.safeParse({ ntfy: { server: 'http://localhost:8080' } }).success).toBe(true);
    expect(AlertSettingsSchema.safeParse({ ntfy: { topic: '../x' } }).success).toBe(false);
    // A topic anyone can guess lets them read approval codes, so a short one is refused.
    expect(AlertSettingsSchema.safeParse({ ntfy: { topic: 'short-topic' } }).success).toBe(false);
    expect(AlertSettingsSchema.safeParse({ ntfy: { topic: 'a-topic-of-at-least-24-letters' } }).success).toBe(true);
    expect(AlertSettingsSchema.safeParse({ email: { to: 'a@b.test\nBcc: x@y.test' } }).success).toBe(false);
    expect((await readAlertSettings()).email.enabled).toBe(false);
  });
});

describe('proposed changes', () => {
  const waiting = run({ runId: 'r9', sessionId: 's9', state: 'waiting', projectName: 'shop', answer: 'Adds a floor.' });
  const propose = async () => {
    vi.stubEnv('CODE_SPACE_PENDING_VALIDATION_PATH', path.join(dir, 'pending.json'));
    settled.length = 0;
    await saveContinuation('r9', AgentRuntimeRequestSchema.parse({ sessionId: 's9', projectRoot: dir, projectName: 'shop', messages: [{ role: 'user', content: 'Add a floor' }], mode: 'code' }));
    await savePendingValidation({ runId: 'r9', sessionId: 's9', projectRoot: dir, projectName: 'shop', prompt: '', instructionPaths: [], isGit: false, unifiedDiff: '', createdAt: 1, proposed: true, files: [{ path: 'q.js', beforeContent: 'a\n', afterContent: 'b\nc\n', deleted: false, existedBefore: true }] });
    const { message, target } = await composeAlert({ event: 'needsYou', run: waiting });
    return { message, code: openReplyCode(target!) };
  };

  it('are named with their size, and kept or dropped from away', async () => {
    const { message, code } = await propose();
    expect(message.body).toContain('q.js +2 -1');
    expect(message.choices.map((choice) => choice.say)).toEqual(['KEEP', 'UNDO']);
    expect(await applyReply({ code, text: 'KEEP' })).toMatch(/written/);
    expect(await applyReply({ code, text: 'KEEP' })).toBeNull();
    const again = await propose();
    expect(await applyReply({ code: again.code, text: 'decline' })).toBe('Dropped the proposed changes.');
    expect(settled).toEqual(['cancel']);
    await vi.waitFor(async () => expect((await listAwayRuns()).map((item) => [item.runId, item.decision, item.sequence])).toEqual([['r9', 'confirm', 7], ['r9', 'cancel', 7]]));
  });

  it('take words of the person’s own as the next message, not as a decision', async () => {
    const { code } = await propose();
    expect(await applyReply({ code, text: 'Decline because the floor is too high' })).toMatch(/started on it/);
    expect(settled).toEqual([]);
    expect(started.at(-1)!.messages.at(-1)!.content).toBe('Decline because the floor is too high');
  });
});

it('asks who words without a code are for when they fit two conversations, and never picks the newest', async () => {
  openReplyCode({ kind: 'followUp', runId: 'a1', sessionId: 'a' });
  const newest = openReplyCode({ kind: 'followUp', runId: 'a2', sessionId: 'a' });
  expect(soleReplyCode()).toBe(newest);
  openReplyCode({ kind: 'followUp', runId: 'b1', sessionId: 'b' });
  expect(soleReplyCode()).toBeNull();
});

it('names a conversation by the name the person gave it in the Mac notice', async () => {
  await renameConversation('s', 'Fix login redirect');
  await saveAlertSettings(AlertSettingsSchema.parse({ delaySeconds: 0, email: { enabled: true, to: 'me@example.com' } }));
  startAlerts();
  park();
  sendRunSignal({ run: run({ state: 'waiting', title: 'Please look at the redirect loop on login' }), before: 'working', toolCallId: 'c1' });
  await vi.waitFor(() => expect(sent.macText).toHaveLength(1));
  expect(sent.macText[0]).toContain('Fix login redirect');
  expect(sent.macText[0]).not.toContain('redirect loop');
});
