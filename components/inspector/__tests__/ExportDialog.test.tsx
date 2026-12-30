import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('@/lib/layout/strategies', () => ({ runLayout: vi.fn(async () => ({})) }));
vi.mock('@/lib/render/svgString', () => ({ renderSvg: vi.fn(() => '<svg data-drawn="fresh"></svg>') }));
vi.mock('@/lib/export/svg', () => ({ serializeSvg: vi.fn(() => '<svg data-drawn="picture"></svg>') }));
vi.mock('@/lib/export/png', () => ({ svgMarkupToPngBlob: vi.fn(async () => new Blob(['png'])) }));
vi.mock('@/lib/export/archive', () => ({ downloadExportFiles: vi.fn(async () => undefined) }));

import { runLayout } from '@/lib/layout/strategies';
import { serializeSvg } from '@/lib/export/svg';
import { downloadExportFiles } from '@/lib/export/archive';
import { useDiagramStore } from '@/lib/state/store';
import { ExportDialog } from '../ExportDialog';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('ExportDialog current layer', () => {
  it('exports the picture on screen for the open layer, without laying it out again', async () => {
    const layerName = 'Frontend and UX Flow';
    const dsl = 'A [color: blue]\nB [color: green]\nA > B';
    useDiagramStore.setState({
      dslText: dsl,
      activeLayer: layerName,
      multiLayer: {
        overview: { name: 'Overview', description: '', dsl: 'Whole' },
        layers: [{ name: layerName, description: '', dsl }],
        generatedAt: 0,
      },
    } as never);
    const svgOnScreen = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const diagramRef = { current: { getSvg: () => svgOnScreen } } as never;

    await act(async () => {
      root.render(
        <ExportDialog open onClose={() => undefined} diagramRef={diagramRef} dslText={dsl} instructionMarkdown="" theme="dark" />,
      );
    });
    const exportButton = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Export')!;
    await act(async () => {
      exportButton.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(serializeSvg).toHaveBeenCalledWith(svgOnScreen, expect.anything());
    expect(runLayout).not.toHaveBeenCalled();
    const files = vi.mocked(downloadExportFiles).mock.calls[0]![0];
    expect(files.map((f) => f.name)).toEqual(['frontend-and-ux-flow.png']);
  });
});
