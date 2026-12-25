// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

const lookup = vi.hoisted(() => vi.fn());
vi.mock('node:dns/promises', () => ({ lookup, default: { lookup } }));

import { checkOutboundModelTarget } from '../outboundUrl';

afterEach(() => lookup.mockReset());

describe('checkOutboundModelTarget', () => {
  it('refuses a public name that leads to the metadata address, in any of its forms', async () => {
    for (const address of ['169.254.169.254', '::ffff:a9fe:a9fe', 'fd00:ec2::254']) {
      lookup.mockResolvedValue([{ address: '93.184.216.34' }, { address }]);
      expect(await checkOutboundModelTarget('http://models.example.com/v1')).toMatchObject({ ok: false });
    }
  });

  it('allows a name that leads to this computer or the local network, and one that does not resolve', async () => {
    lookup.mockResolvedValue([{ address: '192.168.1.20' }]);
    expect(await checkOutboundModelTarget('http://gpu-box.local:8000/v1')).toMatchObject({ ok: true });
    lookup.mockRejectedValue(new Error('ENOTFOUND'));
    expect(await checkOutboundModelTarget('http://nowhere.invalid/v1')).toMatchObject({ ok: true });
  });

  it('judges a literal address without looking it up', async () => {
    expect(await checkOutboundModelTarget('http://127.0.0.1:11434/v1')).toMatchObject({ ok: true });
    expect(await checkOutboundModelTarget('http://[::1]:11434/v1')).toMatchObject({ ok: true });
    expect(await checkOutboundModelTarget('http://169.254.169.254/')).toMatchObject({ ok: false });
    expect(lookup).not.toHaveBeenCalled();
  });
});
