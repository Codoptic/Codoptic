// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SkillForm } from '../SkillForm';
import { ThreadItems } from '../Thread';
import type { ChoiceEntry } from '../liveTypes';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const now = Date.parse('2026-12-28T10:00:00');
const control = (label: string) => container.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null;
const buttonText = (label: string) => Array.from(container.querySelectorAll('button')).find((item) => item.textContent?.trim() === label) as HTMLButtonElement | undefined;

const thread: ChoiceEntry[] = [
  { id: 'e1', at: now, role: 'you', text: 'Tidy my Downloads' },
  { id: 'e2', at: now + 1, role: 'tic', text: 'Done.', canSave: true },
  { id: 'e3', at: now + 2, role: 'you', text: 'Thanks' },
  { id: 'e4', at: now + 3, role: 'tic', text: 'Welcome.' },
];

describe('Save as a skill on a reply', () => {
  it('shows the icon only on a reply the server marked, and tapping it only asks for a draft', async () => {
    const onSaveSkill = vi.fn();
    await act(async () => { root.render(<ol><ThreadItems entries={thread} now={now} name="Tic" onSaveSkill={onSaveSkill} /></ol>); });
    expect(container.querySelectorAll('button[aria-label="Save as a skill"]')).toHaveLength(1);
    await act(async () => { control('Save as a skill')!.click(); });
    expect(onSaveSkill).toHaveBeenCalledWith('e2');
  });

  it('is not offered in a past conversation', async () => {
    await act(async () => { root.render(<ol><ThreadItems entries={thread} now={now} name="Tic" readOnly onSaveSkill={() => undefined} /></ol>); });
    expect(control('Save as a skill')).toBeNull();
  });
});

describe('the keep dialog', () => {
  const initial = { name: 'Tidy Downloads', when: 'When cluttered', steps: '1. List the files.' };

  it('saves only when Keep is tapped, with the words as checked', async () => {
    const onSave = vi.fn(async () => null);
    const onClose = vi.fn();
    await act(async () => { root.render(<SkillForm title="Keep this how-to?" description="Check." initial={initial} outside={false} private={false} onSave={onSave} onClose={onClose} />); });
    expect(onSave).not.toHaveBeenCalled();
    await act(async () => { buttonText('Cancel')!.click(); });
    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
    await act(async () => { buttonText('Keep')!.click(); });
    expect(onSave).toHaveBeenCalledWith(initial);
  });

  it('cannot be kept with no name or no steps', async () => {
    const onSave = vi.fn(async () => null);
    await act(async () => { root.render(<SkillForm title="Keep this how-to?" description="Check." initial={{ ...initial, steps: '  ' }} outside={false} private={false} onSave={onSave} onClose={() => undefined} />); });
    expect(buttonText('Keep')!.disabled || buttonText('Keep')!.getAttribute('aria-disabled') === 'true' || buttonText('Keep')!.className.includes('disabled')).toBe(true);
    await act(async () => { buttonText('Keep')!.click(); });
    expect(onSave).not.toHaveBeenCalled();
  });

  it('says where the words came from', async () => {
    await act(async () => { root.render(<SkillForm title="Keep this how-to?" description="Check." initial={initial} outside private onSave={async () => null} onClose={() => undefined} />); });
    expect(container.textContent).toContain('Made from words someone else wrote');
    expect(container.textContent).toContain('Kept on this Mac');
  });
});

describe('a saved how-to', () => {
  it('renders the steps as markdown', async () => {
    const { SkillsPanel } = await import('../SkillsPanel');
    const tic = { id: 'tic_a', name: 'Tic' } as never;
    const skill = { id: 'skill_a', name: 'Tidy Downloads', when: 'When cluttered', steps: '1. List **the files**.', createdAt: now, updatedAt: now };
    await act(async () => { root.render(<SkillsPanel tic={tic} skills={[skill]} live act={async () => ({ ok: true })} onShowHow={() => undefined} />); });
    await act(async () => { control('Show steps for Tidy Downloads')!.click(); });
    expect(container.querySelector('strong')?.textContent).toBe('the files');
    expect(container.textContent).not.toContain('**the files**');
  });
});

describe('choosing a how-to from the box', () => {
  it('typing "/" lists the saved how-tos, and choosing one reports it without sending anything', async () => {
    const { Composer } = await import('../Composer');
    const onSkill = vi.fn();
    const onSend = vi.fn();
    const attach = { items: [], error: null, busy: false, add: async () => undefined, remove: () => undefined, refs: () => [], clear: () => undefined };
    const skills = [{ id: 'skill_a', name: 'Tidy Downloads' }, { id: 'skill_b', name: 'Invoice check' }];
    await act(async () => {
      root.render(<Composer name="Tic" draft="/tidy" setDraft={() => undefined} busy={false} live attach={attach as never} onSend={onSend} onStop={() => undefined} skills={skills} skill={null} onSkill={onSkill} />);
    });
    const list = container.querySelector('ul[aria-label="Saved how-tos"]');
    expect(list?.textContent).toContain('Tidy Downloads');
    expect(list?.textContent).not.toContain('Invoice check');
    await act(async () => { buttonText('Tidy Downloads')!.click(); });
    expect(onSkill).toHaveBeenCalledWith(skills[0]);
    expect(onSend).not.toHaveBeenCalled();
  });
});
