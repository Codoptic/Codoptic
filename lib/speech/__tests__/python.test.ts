import { describe, expect, it } from 'vitest';
import { choosePython, type Probe } from '../python';

/** A fake machine: each command reports its version, or is missing. */
const machine = (versions: Record<string, string>): Probe => async (command) => versions[command] ?? null;

describe('choosePython', () => {
  it('prefers python3.12 over the newer and older releases', async () => {
    const found = await choosePython(machine({ 'python3.13': '3.13', 'python3.12': '3.12', 'python3.11': '3.11', python3: '3.15' }));
    expect(found).toEqual({ command: 'python3.12', version: '3.12' });
  });

  it('then 3.13, then 3.11, before the default python3', async () => {
    expect((await choosePython(machine({ 'python3.11': '3.11', python3: '3.15', 'python3.13': '3.13' })))?.command).toBe('python3.13');
    expect((await choosePython(machine({ 'python3.11': '3.11', python3: '3.15' })))?.command).toBe('python3.11');
  });

  it('uses the default python3 only when no named release is there, even if it is 3.15', async () => {
    expect(await choosePython(machine({ python3: '3.15' }))).toEqual({ command: 'python3', version: '3.15' });
  });

  it('skips a Python older than 3.9 and reports nothing when none is usable', async () => {
    expect(await choosePython(machine({ 'python3.12': '3.8' }))).toBeNull();
    expect(await choosePython(machine({}))).toBeNull();
  });
});
