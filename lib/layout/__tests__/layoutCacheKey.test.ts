import { describe, expect, it } from 'vitest';
import { compile } from '../../dsl/compiler';
import { diagramHash } from '../layoutCache';

const key = (dsl: string) => diagramHash(compile(dsl), {} as never);

describe('the layout cache key', () => {
  it('changes with what a box says or looks like, not with its colour', () => {
    const of = (box: string, line = 'A > B') => key(`A [${box}]\nB [icon: server]\n${line}`);
    const plain = of('icon: server');
    expect(of('icon: server')).toBe(plain);
    expect(of('icon: server, label: "A much longer name than before"')).not.toBe(plain);
    expect(of('icon: server, shape: cylinder')).not.toBe(plain);
    expect(of('icon: server', 'A > B: a long message on the line')).not.toBe(plain);
    expect(of('icon: server, color: blue')).toBe(of('icon: server, color: green'));
  });
});
