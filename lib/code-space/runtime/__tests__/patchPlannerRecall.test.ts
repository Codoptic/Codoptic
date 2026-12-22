import { describe, expect, it } from 'vitest';
import { selectEvidenceFiles } from '../codeAgentLoop';

const file = (filePath: string, score: number, reasons: string[] = ['route_runtime_surface']) => ({
  path: filePath,
  content: `// ${filePath}`,
  truncated: false,
  mode: 'full' as const,
  lineCount: 1,
  score,
  reasons,
  reasonDetails: [],
  summary: filePath,
  symbols: [],
});

describe('code agent evidence ranking', () => {
  // Keyword-gate audit #7: the weights keyed on request words and on this repository's own folder names.
  it('puts what the person attached or has open first, then follows the context graph score, whatever the request says', () => {
    const files = [
      file('lib/code-space/runtime/agentRuntime.ts', 100),
      file('lib/code-space/runtime/toolRegistry.ts', 90),
      file('src/pricing/CouponButton.tsx', 80),
      file('src/pricing/Pricing.tsx', 70, ['explicit_file']),
      file('package.json', 10, ['package_config']),
    ];
    const pick = (prompt: string) =>
      selectEvidenceFiles({ files, selectedFiles: files.map((item) => item.path) } as never, prompt, 3).map((item: { path: string }) => item.path);
    expect(pick('On the pricing page, rename the Apply coupon button and edit its tooltip.')).toEqual([
      'src/pricing/Pricing.tsx',
      'lib/code-space/runtime/agentRuntime.ts',
      'lib/code-space/runtime/toolRegistry.ts',
    ]);
    expect(pick('Review the Code Space agent runtime tools.')).toEqual(pick('On the pricing page, rename the Apply coupon button.'));
  });
});
