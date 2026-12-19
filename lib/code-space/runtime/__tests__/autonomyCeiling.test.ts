import { describe, expect, it } from 'vitest';
import { autonomyCeiling, clampAutonomy, clampScaleProfile } from '../autonomyCeiling';

describe('autonomy ceiling', () => {
  it('defaults to no restriction', () => {
    expect(autonomyCeiling({})).toBe('full_access_local');
    expect(clampAutonomy('full_access_local', {})).toMatchObject({ value: 'full_access_local', clamped: false });
  });

  it('lowers requests above the operator ceiling and leaves lower ones alone', () => {
    const env = { CODE_SPACE_MAX_AUTONOMY: 'sandbox_autonomy' };
    expect(clampAutonomy('full_access_local', env)).toMatchObject({ value: 'sandbox_autonomy', clamped: true });
    expect(clampAutonomy('auto_safe_tools', env)).toMatchObject({ value: 'auto_safe_tools', clamped: false });
  });

  it('fails closed on an unknown ceiling value and never clamps organization_policy', () => {
    expect(autonomyCeiling({ CODE_SPACE_MAX_AUTONOMY: 'root' })).toBe('suggest_only');
    expect(clampAutonomy('organization_policy', { CODE_SPACE_MAX_AUTONOMY: 'suggest_only' }).clamped).toBe(false);
  });

  it('downgrades the full_access_local scale profile under a lower ceiling', () => {
    const env = { CODE_SPACE_MAX_AUTONOMY: 'auto_safe_tools' };
    expect(clampScaleProfile('full_access_local', env)).toMatchObject({ value: 'deep', clamped: true });
    expect(clampScaleProfile('standard', env)).toMatchObject({ value: 'standard', clamped: false });
    expect(clampScaleProfile(undefined, env).clamped).toBe(false);
  });
});
