import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sent = vi.hoisted(() => ({ mail: [] as Array<{ subject: string; text: string }>, ntfy: [] as unknown[], mac: [] as string[] }));
vi.mock('../channels', () => ({
  sendEmail: async (_s: unknown, _k: unknown, mail: { subject: string; text: string }) => void sent.mail.push(mail),
  sendNtfy: async (_s: unknown, _k: unknown, message: unknown) => void sent.ntfy.push(message),
  notifyMac: async (title: string) => void sent.mac.push(title),
}));
vi.mock('../mailbox', () => ({ ReplyWatcher: class { problem = null; wake = async () => {}; stop = () => {}; } }));

import { getParkedToolCall, parkToolCall, resetPendingApprovals, waitForApproval } from '@/lib/code-space/runtime/pendingToolApproval';
import { clearRunAbort, registerRunAbort } from '@/lib/code-space/runtime/runAbortRegistry';
import type { RunIndexRecord } from '@/lib/code-space/runtime/runIndex';
import { sendRunSignal } from '@/lib/code-space/runtime/runSignals';
import { clearSteerQueue, peekSteerQueue } from '@/lib/code-space/runtime/steerQueue';
import { openReplyCode, openReplyCodes, resetReplyCodes } from '../replies';
import { STUCK_MS, alertFor, alertMail, applyReply, startAlerts } from '../service';
import { AlertSettingsSchema, alertSettingsView, mailAccount, readAlertSecrets, readAlertSettings, saveAlertSettings } from '../settings';

const run = (over: Partial<RunIndexRecord> = {}): RunIndexRecord => ({
  version: 1, runId: 'r1', sessionId: 's', projectRoot: '/p', projectName: 'demo', title: 'Fix it', mode: 'code', state: 'working', startedAt: 0, updatedAt: 0, tokens: 0, turns: 0, pid: 1, ...over,
});
const park = (input: Record<string, unknown> = { command: 'rm -rf build' }) => parkToolCall({ toolCallId: 'c1', runId: 'r1', name: 'run_command', input, createdAt: Date.now() });

let dir = '';
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'alerts-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
  sent.mail.length = sent.ntfy.length = sent.mac.length = 0;
  resetPendingApprovals();
  resetReplyCodes();
  registerRunAbort('r1');
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  clearRunAbort('r1');
  clearSteerQueue('r1');
  await rm(dir, { recursive: true, force: true });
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
    expect(await applyReply({ code: openReplyCode({ kind: 'run', runId: 'r1' }), text: 'stop' })).toBe('The run was stopped.');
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

  it('shows what would run, without secrets, and offers a reply only with a code', () => {
    const call = { toolCallId: 'c1', runId: 'r1', name: 'run_command', input: { command: 'curl -H "Authorization: Bearer sk-abcdefghijklmnopqrstuvwxyz123456" https://x.test' }, createdAt: 0 };
    const mail = alertMail({ event: 'needsYou', run: run({ state: 'waiting' }), call }, 'AAAA-BBBB-CCCC-DDDD');
    expect(mail.subject).toBe('Codoptic needs you: demo [Codoptic AAAA-BBBB-CCCC-DDDD]');
    expect(mail.text).toContain('https://x.test');
    expect(mail.text).toContain('APPROVE');
    expect(mail.text).not.toContain('sk-abcdef');
    expect(alertMail({ event: 'needsYou', run: run({ state: 'waiting' }) }).text).not.toContain('replying');
  });
});

describe('sending', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
  const on = AlertSettingsSchema.parse({ delaySeconds: 0, email: { enabled: true, to: 'me@example.com' }, ntfy: { enabled: true, topic: 't' } });

  it('emails a request with a code, and tells ntfy nothing about the project', async () => {
    await saveAlertSettings(on);
    startAlerts();
    park();
    sendRunSignal({ run: run({ state: 'waiting' }), before: 'working', toolCallId: 'c1' });
    await vi.waitFor(() => expect(sent.mail).toHaveLength(1));
    expect(openReplyCodes()).toHaveLength(1);
    expect(sent.mail[0]!.subject).toContain(openReplyCodes()[0]);
    expect(JSON.stringify(sent.ntfy)).not.toMatch(/demo|Fix it|rm -rf/);
    expect(sent.mac).toEqual(['Codoptic needs you']);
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

  it('calls a run stuck only after the model has been silent for the full time', async () => {
    await saveAlertSettings(on);
    startAlerts();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    sendRunSignal({ run: run({ runId: 'r2', state: 'blocked' }), before: 'working' });
    sendRunSignal({ run: run({ runId: 'r3', state: 'blocked' }), before: 'working' });
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(4));
    sendRunSignal({ run: run({ runId: 'r3', state: 'working' }), before: 'blocked' });
    await vi.advanceTimersByTimeAsync(STUCK_MS - 1_000);
    expect(sent.mac).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(sent.mail).toHaveLength(1));
    expect(sent.mac).toEqual(['A Codoptic run is stuck']);
  });
});

describe('settings', () => {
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
    expect(AlertSettingsSchema.safeParse({ email: { to: 'a@b.test\nBcc: x@y.test' } }).success).toBe(false);
    expect((await readAlertSettings()).email.enabled).toBe(false);
  });
});
