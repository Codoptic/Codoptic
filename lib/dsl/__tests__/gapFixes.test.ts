import { describe, expect, it } from 'vitest';
import { compile } from '../compiler';
import { parse } from '../parser';
import { checkDiagramDsl, limitIssues } from '../check';
import { formatDiagram } from '../formatter';
import { rewriteDeclProp } from '../rewrite';
import { slugify } from '../slug';

describe('node ids from names', () => {
  it('keeps non-Latin names apart instead of giving them all the same id', () => {
    const diagram = compile('支付\n订单\n支付 > 订单');
    expect(diagram.nodes.map((n) => n.id)).toEqual(['支付', '订单']);
  });

  it('falls back to "node" only for a name with no letters or digits', () => {
    expect(slugify('***')).toBe('node');
  });
});

describe('unclosed quotes', () => {
  it('warns that the name runs to the end of the line', () => {
    const { diagnostics } = parse('"Payments API\nLedger');
    expect(diagnostics.some((d) => d.severity === 'warning' && /Unclosed quote on line 1/.test(d.message))).toBe(true);
  });

  it('does not warn for an apostrophe inside an ordinary name', () => {
    const { diagnostics } = parse("Bob's API\nLedger");
    expect(diagnostics.some((d) => /Unclosed quote/.test(d.message))).toBe(false);
  });
});

describe('names that read as file paths', () => {
  it('does not flag a name with one slash', () => {
    const check = checkDiagramDsl('CI/CD\nTCP/IP\nCI/CD > TCP/IP');
    expect(check.warnings.some((w) => /file paths/.test(w.message))).toBe(false);
  });

  it('still flags a real path', () => {
    const check = checkDiagramDsl('lib/dsl/check.ts\nAPI\nlib/dsl/check.ts > API');
    expect(check.warnings.some((w) => /file paths/.test(w.message))).toBe(true);
  });
});

describe('explicit ids survive a rewrite', () => {
  it('writes an id that the name would not give', () => {
    const diagram = compile('Payments [id: pay]\nLedger\nPayments > Ledger');
    const text = formatDiagram(diagram);
    expect(compile(text).nodes.find((n) => n.name === 'Payments')?.id).toBe('pay');
  });
});

describe('line endings', () => {
  it('keeps CRLF after a property edit', () => {
    const source = 'A\r\nB\r\nA > B';
    const next = rewriteDeclProp(source, 'A', 'color', 'red');
    expect(next.split('\r\n').length).toBe(3);
    expect(next).toContain('A [color: red]\r\n');
  });
});

describe('size limits as problems', () => {
  it('reports edges past the limit on line 1', () => {
    const lines = ['Hub'];
    for (let i = 0; i < 90; i += 1) lines.push(`N${i}`, `Hub > N${i}`);
    const issues = limitIssues(compile(lines.join('\n')));
    expect(issues[0]?.line).toBe(1);
    expect(issues[0]?.message).toMatch(/edges is more than 80/);
  });
});
