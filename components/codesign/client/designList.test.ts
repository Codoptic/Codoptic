import { beforeEach, describe, expect, it, vi } from 'vitest';

const listDesigns = vi.fn();
vi.mock('./api', () => ({ listDesigns: (...args: unknown[]) => listDesigns(...args) }));

import { LIST_REUSE_MS, resetDesignListForTests, sharedDesignList } from './designList';

const reply = { status: 200, body: { designs: [] } };

describe('sharedDesignList', () => {
  beforeEach(() => {
    listDesigns.mockReset();
    listDesigns.mockResolvedValue(reply);
    resetDesignListForTests();
  });

  it('joins requests that are still on their way', async () => {
    const [a, b, c] = await Promise.all([sharedDesignList(), sharedDesignList(), sharedDesignList()]);
    expect(listDesigns).toHaveBeenCalledTimes(1);
    expect(a).toBe(reply);
    expect(b).toBe(reply);
    expect(c).toBe(reply);
  });

  it('reuses an answer for a few seconds, then asks again', async () => {
    let clock = 1000;
    await sharedDesignList({ now: () => clock });
    clock += LIST_REUSE_MS - 1;
    await sharedDesignList({ now: () => clock });
    expect(listDesigns).toHaveBeenCalledTimes(1);
    clock += 2;
    await sharedDesignList({ now: () => clock });
    expect(listDesigns).toHaveBeenCalledTimes(2);
  });

  it('asks the server at once when the caller says the list has just changed', async () => {
    await sharedDesignList();
    await sharedDesignList({ fresh: true });
    expect(listDesigns).toHaveBeenCalledTimes(2);
  });

  it('does not keep a failed answer to reuse', async () => {
    listDesigns.mockResolvedValueOnce({ status: 500, body: {} });
    await sharedDesignList();
    await sharedDesignList();
    expect(listDesigns).toHaveBeenCalledTimes(2);
  });
});
