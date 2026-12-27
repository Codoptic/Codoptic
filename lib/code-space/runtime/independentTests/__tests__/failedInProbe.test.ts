import { describe, expect, it } from 'vitest';
import { failedInProbe } from '../tester';
import { probeFile, type TestBench } from '../testBench';

const bench = { kind: 'vitest', folder: 'tests', extension: '.ts', home: '' } as unknown as TestBench;
const probe = `/p/${probeFile(bench, 'P21')}`;
const threw = (rest: string) => `It threw an error: ${rest}`;

describe('failedInProbe', () => {
  it('says so when the probe could not load the module it asked for', () => {
    expect(failedInProbe(threw(`Error: Cannot find module '@/lib/agent/guards'\nRequire stack:\n- ${probe}\n    at Module._resolveFilename (node:internal/modules/cjs/loader:1421:15)`), bench, 'P21')).toBe(true);
  });

  it('looks past the frames of the runtime itself', () => {
    expect(failedInProbe(threw(`TypeError: Invalid URL\n    at new URL (node:internal/url:797:36)\n    at ${probe}:9:5`), bench, 'P21')).toBe(true);
  });

  it('leaves an error from the project to the reader', () => {
    expect(failedInProbe(threw(`Error: Cannot find module 'left-pad'\nRequire stack:\n- /p/lib/agent/guards.ts\n    at require (node:internal/modules/helpers:1:1)\n    at load (/p/lib/agent/guards.ts:3:1)`), bench, 'P21')).toBe(false);
    expect(failedInProbe(threw(`TypeError: x is not a function\n    at build (/p/lib/agent/guards.ts:3:1)\n    at ${probe}:9:5`), bench, 'P21')).toBe(false);
  });
});
