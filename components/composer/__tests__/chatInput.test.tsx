import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { render } = vi.hoisted(() => ({ render: vi.fn(async (_id: string, source: string) => ({ svg: `<svg data-source="${source.split('\n')[0]}"></svg>` })) }));
vi.mock('mermaid', () => ({ default: { initialize: vi.fn(), render } }));

import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import { fetchesWhenDrawn } from '@/components/markdown/Mermaid';
import { Words } from '@/components/phone/parts';
import { RichInput } from '../RichInput';
import { DropCover, useFileDrop } from '../useFileDrop';
import { typeInBox, wordsIn, type Box } from './box';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement;

async function mount(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
});

function drag(type: string, target: Element, files: File[], types = ['Files']) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  // As a browser does: while the drag is over a page it says there are files but does not give them.
  Object.defineProperty(event, 'dataTransfer', { value: { types, files: type === 'drop' ? files : [] } });
  act(() => void target.dispatchEvent(event));
  return event;
}

describe('dropping files', () => {
  function Place({ onFiles }: { onFiles: (files: File[]) => void }) {
    const drop = useFileDrop(onFiles);
    return (
      <div data-place {...drop.handlers}>
        <span data-child>child</span>
        <DropCover over={drop.over} />
      </div>
    );
  }

  it('accepts the drag, shows where to drop, and hands over every file', async () => {
    const onFiles = vi.fn();
    await mount(<Place onFiles={onFiles} />);
    const child = host.querySelector('[data-child]')!;
    drag('dragenter', child, []);
    expect(drag('dragover', child, []).defaultPrevented).toBe(true);
    expect(host.textContent).toContain('Drop to attach');
    const files = [new File(['a'], 'a.png', { type: 'image/png' }), new File(['b'], 'b.md')];
    expect(drag('drop', child, files).defaultPrevented).toBe(true);
    expect(onFiles).toHaveBeenCalledWith(files);
    expect(host.textContent).not.toContain('Drop to attach');
  });

  it('leaves a drag of text alone, and never lets a file dropped outside open in the tab', async () => {
    await mount(<Place onFiles={() => undefined} />);
    expect(drag('dragover', host.querySelector('[data-child]')!, [], ['text/plain']).defaultPrevented).toBe(false);
    expect(drag('drop', document.body, []).defaultPrevented).toBe(true);
  });
});

describe('the message box', () => {
  const sent = vi.fn();
  function Box_({ start = '' }: { start?: string }) {
    const [value, setValue] = useState(start);
    return <RichInput value={value} onChange={setValue} onSubmit={(words) => sent(words)} label="Message" testId="box" commandNames={['qa-tester']} />;
  }
  const box = () => host.querySelector<HTMLElement>('[data-testid="box"]')!;
  const enter = (init: KeyboardEventInit = {}) => act(() => void box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })));

  it('turns ``` and Enter into a code block, where Enter is a line and ⌘Enter sends', async () => {
    sent.mockClear();
    await mount(<Box_ />);
    await act(async () => typeInBox(box(), '```ts'));
    enter();
    expect(box().querySelector('pre code')).toBeTruthy();
    await act(async () => void (box() as Box).editor.view.dispatch((box() as Box).editor.state.tr.insertText('const a = 1;')));
    enter();
    expect(sent).not.toHaveBeenCalled();
    enter({ metaKey: true });
    expect(sent).toHaveBeenCalledWith('```ts\nconst a = 1;\n\n```');
  });

  it('formats a quote and inline code put into it, marks a command, and sends Markdown', async () => {
    sent.mockClear();
    await mount(<Box_ start={'> quoted\n\nrun `npm test` with /qa-tester'} />);
    expect(box().querySelector('blockquote')?.textContent).toBe('quoted');
    expect(box().querySelector('code')?.textContent).toBe('npm test');
    expect(box().querySelector('.ref-token--command')?.textContent).toBe('/qa-tester');
    expect(wordsIn(box())).toBe('> quoted\n\nrun `npm test` with /qa-tester');
    enter();
    expect(sent).toHaveBeenCalledWith('> quoted\n\nrun `npm test` with /qa-tester');
  });

  it('formats only asterisks while typing, so names with underscores are sent as typed', async () => {
    await mount(<Box_ />);
    const type = async (words: string) => {
      for (const char of words) {
        await act(async () => {
          const { view } = (box() as Box).editor;
          const { from, to } = view.state.selection;
          const insert = () => view.state.tr.insertText(char, from, to);
          if (!view.someProp('handleTextInput', (handle) => handle(view, from, to, char, insert))) view.dispatch(insert());
        });
      }
    };
    await type('__init__ and _x_ and **bold** ');
    expect(box().querySelector('em')).toBeNull();
    expect(box().querySelector('strong')?.textContent).toBe('bold');
    expect(wordsIn(box())).toBe('__init__ and _x_ and **bold** ');
  });

  it('previews a diagram being written', async () => {
    vi.useFakeTimers();
    try {
      await mount(<Box_ start={'```mermaid\ngraph TD\n  A-->B\n```'} />);
      await act(async () => void (await vi.advanceTimersByTimeAsync(500)));
      expect(host.querySelector('[aria-label="Diagram preview"] svg')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
/** A diagram is drawn once it stops changing (MERMAID_SETTLE_MS), so the messages wait for that. */
const drawn = async (check: () => boolean) => {
  for (let i = 0; i < 60 && !check(); i += 1) await settle();
};
const DIAGRAM = '```mermaid\ngraph TD\n  A-->B\n```';

describe('messages', () => {
  it('draws Mermaid even where the chat brings its own code block', async () => {
    await mount(<MarkdownRenderer markdown={`${DIAGRAM}\n\n\`\`\`js\n1\n\`\`\``} componentsOverride={{ pre: ({ children }) => <pre data-own>{children}</pre> }} />);
    await drawn(() => Boolean(host.querySelector('[data-mermaid] svg')));
    expect(host.querySelector('[data-mermaid] svg')).toBeTruthy();
    expect(host.querySelectorAll('pre[data-own]')).toHaveLength(1);
  });

  it('draws Mermaid in Tic', async () => {
    await mount(<Words text={DIAGRAM} />);
    await drawn(() => Boolean(host.querySelector('[data-mermaid] svg')));
    expect(host.querySelector('[data-mermaid] svg')).toBeTruthy();
  });

  it('does not draw a diagram that would load something from outside', async () => {
    expect(fetchesWhenDrawn('graph TD\n A["<img src=https://x.test/?k=1>"]')).toBe(true);
    expect(fetchesWhenDrawn('graph TD\n A@{ img: "https://x.test/p.png" }')).toBe(true);
    expect(fetchesWhenDrawn('graph TD\n A-->B[image viewer]')).toBe(false);
    render.mockClear();
    await mount(<Words text={'```mermaid\ngraph TD\n A["<img src=https://x.test/a>"]\n```'} />);
    await drawn(() => Boolean(host.textContent?.includes('would load an outside file')));
    expect(render).not.toHaveBeenCalled();
    // Shown as its source in a code block, with the reason, rather than as an error.
    expect(host.querySelector('pre')?.textContent).toContain('x.test/a');
    expect(host.textContent).toContain('would load an outside file');
  });

  it('keeps what a person typed that looks like HTML, without making elements of it', async () => {
    const typed = 'use <div> and Array<string>\n\n<img src=x onerror=alert(1)>';
    for (const node of [<Words key="w" text={typed} asTyped />, <MarkdownRenderer key="m" markdown={typed} asTyped />]) {
      await mount(node);
      expect(host.textContent).toContain('use <div> and Array<string>');
      expect(host.textContent).toContain('<img src=x onerror=alert(1)>');
      expect(host.querySelector('img')).toBeNull();
      act(() => root!.unmount());
      host.remove();
    }
    root = null;
  });

  it('shows skills and tool-server words as links with a symbol, not inside code or paths', async () => {
    const opened = vi.fn();
    await mount(
      <MarkdownRenderer
        markdown={'/liam-skills:device-cleanup then /qa-tester, mcp__neon__run_sql and @notion:page/1.\n\nsee /usr/local and `/qa-tester`'}
        references={{ commands: ['qa-tester'], servers: ['notion'] }}
        onReference={opened}
        componentsOverride={{ a: ({ children }) => <a data-plain>{children}</a> }}
      />,
    );
    expect([...host.querySelectorAll('[data-reference]')].map((el) => el.textContent)).toEqual(['/liam-skills:device-cleanup', '/qa-tester', 'mcp__neon__run_sql', '@notion:page/1']);
    expect(host.querySelector('[data-reference] svg')).toBeTruthy();
    act(() => host.querySelector<HTMLButtonElement>('button[data-reference]')!.click());
    expect(opened).toHaveBeenCalledWith('command', 'liam-skills:device-cleanup');
  });
});
