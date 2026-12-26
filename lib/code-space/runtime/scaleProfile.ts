export const RUNTIME_SCALE_PROFILES = ['standard', 'deep', 'massive', 'full_access_local'] as const;

export type RuntimeScaleProfile = (typeof RUNTIME_SCALE_PROFILES)[number];

export interface RuntimeScaleLimits {
  profile: RuntimeScaleProfile;
  /** The same failure, with no change in it, this many times in a row means a repair is getting nowhere. */
  repeatedFailureLimit: number;
}

export function normalizeRuntimeScaleProfile(value: unknown, mode: 'ask' | 'plan' | 'code' = 'code'): RuntimeScaleProfile {
  if (value === 'standard' || value === 'deep' || value === 'massive' || value === 'full_access_local') return value;
  return mode === 'code' ? 'deep' : 'standard';
}

export function runtimeScaleLimits(profile: unknown, mode: 'ask' | 'plan' | 'code' = 'code'): RuntimeScaleLimits {
  const name = normalizeRuntimeScaleProfile(profile, mode);
  return { profile: name, repeatedFailureLimit: name === 'full_access_local' ? 4 : 3 };
}

export function profileAllowsFullLocalAccess(profile: unknown): boolean {
  return normalizeRuntimeScaleProfile(profile) === 'full_access_local';
}
