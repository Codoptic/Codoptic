import { describe, expect, it } from 'vitest';
import { validateSyntaxLightweight } from '../editBlocks';
import { scriptSyntaxIssues } from '../tsSyntax';

// The compiler throws when it is asked for the output of a declaration file. A run that had installed a package with such files could not
// finish: its last step failed every minute for half an hour (comparison of 2 January 2027, ambiguous-ask).

describe('a TypeScript declaration file', () => {
  it.each(['types.d.ts', 'node_modules/lru-cache/index.d.mts', 'a.d.cts', 'styles.d.css.ts'])('is checked without a fault of the compiler: %s', (path) => {
    expect(scriptSyntaxIssues(path, 'export declare const limit: number;\nexport function take(n: number): string;\ndeclare module "x";\n')).toEqual([]);
    expect(validateSyntaxLightweight(path, 'declare global { interface Window { ready: boolean } }\nexport {};\n')).toEqual([]);
  });

  it('still has its broken lines reported, with the line', () => {
    const issues = scriptSyntaxIssues('types.d.ts', 'export interface A {\n  name: string;\n\nexport type B = ;\n');
    expect(issues.length).toBeGreaterThan(0);
    expect(issues[0]!.line).toBe(4);
  });
});
