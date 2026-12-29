import { expect, it } from 'vitest';
import { quoteMermaidLabels } from '../mermaidLabels';

const line = (text: string) => quoteMermaidLabels(`flowchart TD\n${text}`)?.split('\n')[1] ?? text;

it.each([
  ['B -- No --> D[Set min = items[0].price]', 'B -- No --> D["Set min = items[0].price"]'],
  ['A[Start largest(items)] --> B{items.length === 0?}', 'A["Start largest(items)"] --> B{items.length === 0?}'],
  ['F{item.price < min?}', 'F{"item.price < min?"}'],
  ['A[f(x)] --> B[g(y)]', 'A["f(x)"] --> B["g(y)"]'],
  ['A -->|calls f(x)| B(done)', 'A -->|"calls f(x)"| B(done)'],
  ['A[Say "hi"]:::big', 'A["Say #quot;hi#quot;"]:::big'],
  ['A([Start (now)]) --> B[(rows [all])]', 'A(["Start (now)"]) --> B[("rows [all]")]'],
])('puts %s in quotes', (before, after) => expect(line(before)).toBe(after));

it('leaves what is right, what is quoted and other kinds of diagram alone', () => {
  for (const right of ['A[Start] --> B((Stop))', 'A["f(x)"] --> B', 'A{{six}} --> B[[sub]] & C', 'style A fill:#fff', 'click A call go(1)']) expect(quoteMermaidLabels(`flowchart LR\n${right}`)).toBeNull();
  expect(quoteMermaidLabels('sequenceDiagram\nA->>B: f(x[0])')).toBeNull();
});

it('is quick on a long line', () => {
  const started = Date.now();
  quoteMermaidLabels(`flowchart TD\n${'A['.repeat(950)}\n${'x[a]'.repeat(480)}`);
  expect(Date.now() - started).toBeLessThan(300);
});
