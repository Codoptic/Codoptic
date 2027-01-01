'use client';

import { Play, Target } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, Field, Segmented, ErrorLine, field } from '@/components/ui';
import { proposeImproveCard, startImproveGoal, tryImproveMeasure, type ImproveCardProposal, type ImproveProvider, type TryResult } from '@/lib/code-space/client/improveRequests';
import type { ImproveSettings } from '@/lib/code-space/runtime/goalStore';

/** The card's fields as the person sees them. Every one can be changed before Start. */
interface Draft {
  command: string;
  ruleKind: 'line' | 'json';
  pattern: string;
  jsonPath: string;
  direction: 'lower' | 'higher';
  checksCommand: string;
  target: string;
  maxHours: string;
}

/** The try's words when the measure was changed while it ran. */
const STALE_TRY = 'The measure was changed while it ran.';

/** The try's words when no rule read a number from the output: the card then asks the model once more with that output. */
const NO_NUMBER_READ = /no number|not json/i;

/** Reads nothing: used only to run the command once before a rule is chosen. */
const NO_RULE_YET = { kind: 'line' as const, pattern: '(?!)(x)' };

const DIRECTIONS = [
  { id: 'lower' as const, label: 'Lower is better' },
  { id: 'higher' as const, label: 'Higher is better' },
];
const RULES = [
  { id: 'line' as const, label: 'From a line of text' },
  { id: 'json' as const, label: 'From a JSON field' },
];

function draftFrom(card: ImproveCardProposal): Draft {
  const s = card.settings;
  return {
    command: s.command,
    ruleKind: s.rule.kind,
    pattern: s.rule.kind === 'line' ? s.rule.pattern : '',
    jsonPath: s.rule.kind === 'json' ? s.rule.path.join('.') : '',
    direction: s.direction,
    checksCommand: s.checksCommand ?? '',
    target: s.target !== undefined ? String(s.target) : '',
    maxHours: s.maxHours !== undefined ? String(s.maxHours) : '',
  };
}

/** The draft as the goal's settings. Words when a field is not usable yet. */
export function settingsFromDraft(draft: Draft): { ok: true; settings: ImproveSettings } | { ok: false; error: string } {
  const command = draft.command.trim();
  if (!command) return { ok: false, error: 'Add the command that prints the number.' };
  const rule: ImproveSettings['rule'] | null = draft.ruleKind === 'line'
    ? draft.pattern.trim() ? { kind: 'line', pattern: draft.pattern.trim() } : null
    : draft.jsonPath.trim() ? { kind: 'json', path: draft.jsonPath.split('.').map((key) => key.trim()).filter(Boolean) } : null;
  if (!rule) return { ok: false, error: draft.ruleKind === 'line' ? 'Add the pattern that reads the number.' : 'Add the field that holds the number.' };
  const target = draft.target.trim() ? Number(draft.target) : undefined;
  if (target !== undefined && !Number.isFinite(target)) return { ok: false, error: 'The target must be a number, or left empty.' };
  const maxHours = draft.maxHours.trim() ? Number(draft.maxHours) : undefined;
  if (maxHours !== undefined && (!Number.isFinite(maxHours) || maxHours <= 0)) return { ok: false, error: 'The time limit must be a number of hours, or left empty.' };
  return {
    ok: true,
    settings: {
      command,
      rule,
      direction: draft.direction,
      ...(target !== undefined ? { target } : {}),
      ...(draft.checksCommand.trim() ? { checksCommand: draft.checksCommand.trim() } : {}),
      ...(maxHours !== undefined ? { maxHours } : {}),
    },
  };
}

/**
 * The card a sentence becomes: the command, the number it reads, the way that is better, and the optional checks, target and time
 * limit. "Try the measure" runs the command once and shows what it read. Start begins the goal once.
 */
export function ImproveCard({
  card, pending = false, projectRoot, projectName, sessionId, provider, onStarted, onSendNormal, onClose,
}: {
  card: ImproveCardProposal;
  /** The model is still being asked: the fields fill when it answers, and Try and Start wait. */
  pending?: boolean;
  projectRoot: string;
  projectName: string;
  sessionId: string;
  provider: ImproveProvider;
  onStarted: (goal: unknown) => void;
  /** Absent on a card from the conversation: the message was already sent as an ordinary one. */
  onSendNormal?: () => void;
  /** Closes the card. The sentence it came from is the caller's to put back. */
  onClose?: () => void;
}) {
  // The answer to the card's second question, asked with the try's output. It replaces the card's proposal; typed fields stay.
  const [again, setAgain] = useState<ImproveCardProposal | null>(null);
  const [asking, setAsking] = useState(false);
  const [askNote, setAskNote] = useState<string | null>(null);
  const asked = useRef('');
  const shown = again ?? card;
  const [draft, setDraft] = useState<Draft>(() => draftFrom(card));
  const [tried, setTried] = useState<TryResult | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [trying, setTrying] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A field the person has typed into is never overwritten by an answer that arrives later.
  const typed = useRef(new Set<keyof Draft>());
  // Counts the edits: a try that answers after an edit is about the old measure, so its number is not shown.
  const edits = useRef(0);
  const update = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    edits.current += 1;
    typed.current.add(key);
    setDraft((current) => ({ ...current, [key]: value }));
    setTried(null);
  };
  // Keyed on the values, not the object: the timeline passes a new object on every render.
  const answerKey = JSON.stringify([shown.settings, shown.reason, pending]);
  useEffect(() => {
    const fresh = draftFrom(shown);
    setDraft((current) => {
      const merged = { ...fresh } as Record<keyof Draft, string>;
      for (const key of typed.current) merged[key] = current[key];
      return merged as Draft;
    });
    if (!pending) setTried(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answerKey]);

  // A try that read no number: the model is asked once more, with the lines the command printed. Once per output.
  useEffect(() => {
    if (!tried || tried.ok || trying || !tried.sample.trim() || !NO_NUMBER_READ.test(tried.error ?? '')) return;
    if (asked.current === tried.sample) return;
    asked.current = tried.sample;
    setAsking(true);
    setAskNote(null);
    const printed = { command: draft.command.trim(), output: tried.sample };
    void proposeImproveCard(shown.sentence, provider, projectRoot, printed).then(({ card: next, unreachable }) => {
      setAsking(false);
      if (next) { setAgain(next); setAskNote('The rule was filled in from the output. Try the measure to check it.'); }
      else setAskNote(unreachable ? 'The model could not be asked again. Set the rule by pressing a number, or type it.' : 'The model named no number to read from this output.');
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tried]);

  /** One run of the measure with the rule as it stands. Returns the result, which the card keeps for its words and choices. */
  const tryMeasure = async (): Promise<TryResult> => {
    const built = settingsFromDraft(draft);
    // No rule yet: the command still runs once, so the numbers it prints can be pressed. The placeholder reads nothing.
    const noRuleYet = !built.ok && draft.command.trim() !== '' && (draft.ruleKind === 'line' ? !draft.pattern.trim() : !draft.jsonPath.trim());
    if (!built.ok && !noRuleYet) {
      const failed: TryResult = { ok: false, error: built.error, sample: '', notices: [], choices: [], frozen: [] };
      setTried(failed);
      return failed;
    }
    setTrying(true);
    setError(null);
    setChosen(null);
    const command = draft.command.trim();
    const rule = built.ok ? built.settings.rule : NO_RULE_YET;
    const editsAtStart = edits.current;
    const ran = await tryImproveMeasure({ projectRoot, command, rule });
    if (editsAtStart !== edits.current) {
      // The measure was changed while it ran: this answer is for the old one, so it is not shown and does not start a goal.
      setTrying(false);
      return { ...ran, ok: false, value: undefined, error: STALE_TRY };
    }
    // Numbers on offer: the rule reads none of them yet, which is not an error.
    const result: TryResult = noRuleYet ? { ...ran, ok: false, value: undefined, error: 'Press the number to measure below. It sets the rule.' }
      : !ran.ok && ran.choices.length > 0 ? { ...ran, error: 'The rule reads no number in this output yet.' } : ran;
    setTrying(false);
    setTried(result);
    return result;
  };

  /** Presses a number the try showed: the rule that reads it is set, and the card says what it reads. No pattern is typed. */
  const choose = (index: number) => {
    const choice = tried?.choices[index];
    if (!choice) return;
    typed.current.add('ruleKind');
    typed.current.add('pattern');
    typed.current.add('jsonPath');
    const { rule } = choice;
    setDraft((current) => ({
      ...current,
      ruleKind: rule.kind,
      pattern: rule.kind === 'line' ? rule.pattern : current.pattern,
      jsonPath: rule.kind === 'json' ? rule.path.join('.') : current.jsonPath,
    }));
    setChosen(index);
  };

  const start = async () => {
    if (pending) return;
    const built = settingsFromDraft(draft);
    if (!built.ok) return setError(built.error);
    // Start with no try, or after a change: the measure runs first. The goal starts only when it reads a number.
    if (!tried?.ok) {
      const result = await tryMeasure();
      // Said beside Start: the measure's own words are further up, and a click that only measured looked like one that did nothing.
      if (!result.ok && result.error === STALE_TRY) return setError('Not started: the measure was changed while it ran. Press Start again.');
      if (!result.ok) return setError(result.choices.length > 0 ? 'Not started: the rule read no number this time. Press the number above, then Start.' : 'Not started: the measure gave no number. The reason is above.');
    }
    setStarting(true);
    setError(null);
    const started = await startImproveGoal(sessionId, { projectRoot, projectName, improve: built.settings, ...provider });
    setStarting(false);
    if (started.ok) onStarted(started.goal);
    else setError(started.error);
  };

  const line = draft.ruleKind === 'line';
  return (
    <section aria-label="Measure card" className="rounded-lg border border-ink-600 bg-ink-900 p-3 text-[13px] leading-5 text-ink-100">
      <p className="flex items-start gap-2"><Target size={16} aria-hidden className="mt-0.5 shrink-0 text-accent" /><span className="min-w-0"><span className="font-semibold">Improve a number</span><span className="block text-ink-300">{card.reason}</span></span></p>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Field label="Command that prints the number" className="sm:col-span-2">
          <input className={field} value={draft.command} onChange={(event) => update('command', event.target.value)} spellCheck={false} />
        </Field>
        <details className="sm:col-span-2 rounded-md border border-ink-600 bg-ink-950 p-2.5">
          <summary className="cursor-pointer text-ink-100">Edit the rule</summary>
          <div className="mt-3 grid gap-3">
            <Segmented label="Where the number is" value={draft.ruleKind} options={RULES} onChange={(value) => update('ruleKind', value)} />
            {line ? (
              <Field label="Pattern around the number, with one bracket">
                <input className={field} value={draft.pattern} onChange={(event) => update('pattern', event.target.value)} spellCheck={false} placeholder="time: ([0-9.]+)" />
              </Field>
            ) : (
              <Field label="Field that holds the number, keys separated by dots">
                <input className={field} value={draft.jsonPath} onChange={(event) => update('jsonPath', event.target.value)} spellCheck={false} placeholder="bench.time" />
              </Field>
            )}
          </div>
        </details>
        <Segmented label="Which way is better" value={draft.direction} options={DIRECTIONS} onChange={(value) => update('direction', value)} className="sm:col-span-2" />
        <Field label="Checks that must still pass (optional)">
          <input className={field} value={draft.checksCommand} onChange={(event) => update('checksCommand', event.target.value)} spellCheck={false} placeholder="npm test" />
          {!pending && !draft.checksCommand.trim() ? <span className="mt-1 block text-ink-300">With no check, a second model reads each change, but nothing runs to show that the results are still right.</span> : null}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Target (optional)">
            <input className={field} inputMode="decimal" value={draft.target} onChange={(event) => update('target', event.target.value)} />
          </Field>
          <Field label="Time limit in hours (optional)">
            <input className={field} inputMode="decimal" value={draft.maxHours} onChange={(event) => update('maxHours', event.target.value)} />
          </Field>
        </div>
      </div>

      <div className="mt-3 rounded-md border border-ink-600 bg-ink-950 p-2.5" aria-live="polite">
        <div className="flex flex-wrap items-center gap-2">
          <Button tone="plain" filled onClick={() => void tryMeasure()} busy={trying || pending}>Try the measure</Button>
          {!tried && !trying ? <span className="text-ink-300">Not tried yet. The command runs once, and you see the number it reads.</span> : null}
        </div>
        {tried?.ok ? (
          <div className="mt-2 space-y-1.5">
            <p className="text-ink-100">One run reads <span className="font-semibold tabular-nums">{tried.value}</span> from this output.</p>
            {tried.sample ? <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded bg-ink-900 p-2 font-mono text-[12px] text-ink-300">{tried.sample}</pre> : null}
          </div>
        ) : null}
        {tried && !tried.ok && !trying ? (tried.choices.length === 0 ? <p role="alert" className="mt-2 text-warn">{tried.error}</p> : <p className="mt-2 text-ink-300">{tried.error}</p>) : null}
        {asking ? <p role="status" className="mt-2 text-ink-300">Asking again with the output the command printed.</p> : null}
        {askNote && !asking ? <p role="status" className="mt-2 text-ink-300">{askNote}</p> : null}
        {tried && !trying && tried.choices.length > 0 ? (
          <div className="mt-3">
            <p className="text-ink-300">Press the number to measure. The card reads it the same way next time.</p>
            <ul className="mt-1.5 flex flex-col gap-1.5">
              {tried.choices.map((choice, index) => (
                <li key={`${index}:${choice.context}`}>
                  <button type="button" aria-pressed={chosen === index} onClick={() => choose(index)} className={`flex w-full min-w-0 items-baseline gap-2 rounded-md border px-2 py-1 text-left ${chosen === index ? 'border-accent bg-ink-900 text-ink-100' : 'border-ink-600 bg-ink-900 text-ink-100 hover:border-ink-300'}`}>
                    <span className="shrink-0 font-semibold tabular-nums">{choice.value}</span>
                    <span className="min-w-0 truncate font-mono text-[12px] text-ink-300">{choice.context}</span>
                    {chosen === index ? <span className="shrink-0 text-accent">Chosen</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {tried?.notices.map((note) => <p key={note} className="mt-2 text-ink-300">{note}</p>)}
        {tried && !trying && tried.frozen.length > 0 ? <p className="mt-2 text-ink-300">Frozen while the loop runs, so they cannot change: {tried.frozen.join(', ')}.</p> : null}
      </div>

      <ErrorLine message={error} className="mt-2" />

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button tone="go" filled icon={Play} busy={starting || pending || trying} onClick={start}>{trying ? 'Measuring' : 'Start'}</Button>
        {onSendNormal ? <Button tone="plain" filled onClick={onSendNormal}>Send as a normal message</Button> : null}
        {onClose ? <Button tone="plain" filled onClick={onClose}>Close</Button> : null}
        <span className="min-w-0 text-ink-300">Runs on a copy of {projectName}. Nothing is merged.</span>
      </div>
    </section>
  );
}
