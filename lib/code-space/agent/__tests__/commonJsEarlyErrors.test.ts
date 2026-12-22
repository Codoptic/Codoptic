import { describe, expect, it } from 'vitest';
import { scriptSyntaxIssues } from '../tsSyntax';

// Re-bench sys3b: services/agent.js had `const { compactEvaluation } = require('./agent')` beside
// `function compactEvaluation`. TypeScript's parser accepted it; Node refused to load it, and twelve hidden tests failed.

describe('a CommonJS file Node would refuse to load', () => {
  it('reports a const and a function of the same name, at the line V8 names', () => {
    const issues = scriptSyntaxIssues('services/agent.js', "const { compactEvaluation } = require('./other');\n\nfunction compactEvaluation(report) {\n  return report;\n}\nmodule.exports = { compactEvaluation };\n");
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toMatch(/compactEvaluation.*already been declared/);
    expect(issues[0]!.line).toBe(3);
  });

  it('reports a name declared twice with const', () => {
    expect(scriptSyntaxIssues('a.cjs', 'const a = 1;\nconst a = 2;\n')[0]?.message).toMatch(/already been declared/);
  });

  it('leaves alone valid CommonJS, ES modules, JSX in .js, shebang scripts and top-level await', () => {
    expect(scriptSyntaxIssues('ok.js', "'use strict';\nconst fs = require('fs');\nfunction f() { return missing + 1; }\nmodule.exports = { f };\n")).toEqual([]);
    expect(scriptSyntaxIssues('esm.js', "import fs from 'fs';\nconst a = 1;\nexport const b = a;\n")).toEqual([]);
    expect(scriptSyntaxIssues('App.js', "const React = require('react');\nfunction App() { return <div className=\"x\">hi</div>; }\nmodule.exports = App;\n")).toEqual([]);
    expect(scriptSyntaxIssues('bin/cli.js', "#!/usr/bin/env node\nconsole.log(process.argv);\n")).toEqual([]);
    expect(scriptSyntaxIssues('script.js', "const data = await Promise.resolve(1);\nconsole.log(data);\n")).toEqual([]);
  });

  it('does not run the file', () => {
    expect(scriptSyntaxIssues('boom.js', "throw new Error('ran');\n")).toEqual([]);
  });
});

describe('an ES module under "type": "module" with no import or export', () => {
  it('may declare require, module or __dirname itself', () => {
    expect(scriptSyntaxIssues('esm-like.js', "const require = globalThis.makeRequire();\nconst __dirname = '/x';\nconsole.log(require, __dirname);\n")).toEqual([]);
  });
});
