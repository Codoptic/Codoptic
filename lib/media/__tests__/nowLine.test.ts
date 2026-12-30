/** The top of the Pictures section: which model is used now and its cost, or the one first step when none is ready. */
import { describe, expect, it } from 'vitest';
import { picturesView } from '../view';

const none = { key: () => '', localEndpoint: '' };

describe('the Pictures section says what happens now', () => {
  it('with no key and no runner, names the one first step: a FreeRouter key in Models and keys', () => {
    const view = picturesView(none, {}, 0);
    expect(view.now.ready).toBe(false);
    expect(view.now.firstStep).toContain('Add a FreeRouter key in Models and keys');
    expect(view.now.firstStep).toContain('free');
  });

  it('with a FreeRouter key, says which model is used and that it costs nothing', () => {
    const view = picturesView({ key: (p) => (p === 'freerouter' ? 'k' : ''), localEndpoint: '' }, {}, 0);
    expect(view.now.ready).toBe(true);
    expect(view.now.text).toContain('FLUX.1 schnell');
    expect(view.now.text).toContain('no charge');
    expect(view.now.firstStep).toBeNull();
  });

  it('uses no wording that points at a vague "Settings"', () => {
    const view = picturesView(none, {}, 0);
    for (const route of view.routes) expect(route.note).not.toMatch(/in Settings/);
  });
});

describe('a finished set up on this Mac', () => {
  it('makes the local model ready, with no address typed', async () => {
    const { MANAGED_LOCAL } = await import('../localSetup');
    const view = picturesView({ key: () => '', localEndpoint: MANAGED_LOCAL }, {}, 0);
    expect(view.routes.find((r) => r.id === 'local/z-image-turbo')!.ready).toBe(true);
    expect(view.now.text).toContain('Z-Image Turbo on this Mac');
  });
});
