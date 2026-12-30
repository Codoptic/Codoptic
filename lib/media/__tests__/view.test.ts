import { describe, expect, it } from 'vitest';
import { picturesView } from '../view';

describe('Pictures settings view', () => {
  it('says in plain words why each route is not ready', () => {
    const view = picturesView({ key: () => '', localEndpoint: '' }, {}, 0);
    const local = view.routes.find((r) => r.id === 'local/z-image-turbo')!;
    const paid = view.routes.find((r) => r.id === 'openai/gpt-image-2.6-flare')!;
    expect(local.ready).toBe(false);
    expect(local.note).toContain('local picture runner');
    expect(paid.ready).toBe(false);
    expect(paid.note).toContain('Add your OpenAI key in Models and keys');
  });

  it('shows the cap, the local address, this month\'s spend and the price status', () => {
    const view = picturesView({ key: (p) => (p === 'openai' ? 'k' : ''), localEndpoint: 'http://127.0.0.1:8190' }, { localEndpoint: 'http://127.0.0.1:8190', monthlyPaidCapUsd: 5 }, 1.25);
    expect(view.localEndpoint).toBe('http://127.0.0.1:8190');
    expect(view.monthlyPaidCapUsd).toBe(5);
    expect(view.spentThisMonthUsd).toBe(1.25);
    expect(view.routes.find((r) => r.id === 'openai/gpt-image-2.6-flare')!.price).toBe('price not known');
    expect(view.routes.find((r) => r.id === 'openai/gpt-image-2.6-flare')!.note).toContain('asks you first');
  });
});
