import { describe, expect, it } from 'vitest';
import { acrossRuns, bareProgram } from '../tester';

// Right work was called faulty for not remembering between two runs what it was asked to hold in memory (2 January 2027).
const show = "import { show, runProgram } from './codoptic-show.mjs';\n";

describe('a probe that looks in one run for what another did', () => {
  it('is one with two runs, or a call to the code and then a run', () => {
    expect(acrossRuns(`${show}await runProgram('bin/todo.js', ['add', 'a']); await show(() => runProgram('bin/todo.js', ['list']));`)).toBe(true);
    expect(acrossRuns(`${show}import { add } from '../src/store.js';\nadd('a'); await show(() => runProgram('bin/todo.js', ['list']));`)).toBe(true);
    expect(acrossRuns("const { add } = require('../src/store.js');\nadd('a'); runProgram('bin/todo.js', ['list']);")).toBe(true);
  });

  it('is not one run on its own, or calls with no run', () => {
    expect(acrossRuns(`${show}await show(() => runProgram('bin/todo.js', ['add', 'a']));`)).toBe(false);
    expect(acrossRuns(`${show}import { add, list } from '../src/store.js';\nadd('a'); await show(() => list());`)).toBe(false);
  });
});

describe('a probe that runs a command of the system as a file of the project', () => {
  it('is turned back with what the helper can run', () => {
    expect(bareProgram("runProgram('npm', ['test'])")).toMatch(/npm is no file of this project/);
    expect(bareProgram('run_program("node", ["bin/a.js"])')).toMatch(/node is no file/);
  });

  it('is not one that names a program by its path', () => {
    for (const code of ["runProgram('bin/todo.js', ['npm'])", "runProgram('./todo', [])", 'run_program("tool.py", [])']) expect(bareProgram(code), code).toBeNull();
  });
});
