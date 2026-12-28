// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { NewVersion } from '../PhoneApp';

let host: HTMLDivElement;
let root: Root;
const show = async (build?: string) => { await act(async () => root.render(<NewVersion build={build} />)); };
const offered = () => [...host.querySelectorAll('button')].some((button) => button.textContent?.includes('Update'));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

it('says nothing while the Mac runs the build the app was loaded with', async () => {
  await show();
  await show('one');
  await show('one');
  expect(offered()).toBe(false);
});

it('offers the update once the Mac runs a newer build', async () => {
  await show('one');
  await show('two');
  expect(offered()).toBe(true);
});
