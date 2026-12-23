import {
  RUNTIME_SCALE_PROFILES,
  normalizeRuntimeScaleProfile,
  type RuntimeScaleProfile,
} from '@/lib/code-space/runtime/scaleProfile';

export type { RuntimeScaleProfile };

export interface RuntimeScaleProfileMeta {
  profile: RuntimeScaleProfile;
  label: string;
  shortLabel: string;
  description: string;
  accentClassName: string;
  buttonClassName: string;
  menuItemClassName: string;
}

export const DEFAULT_RUNTIME_SCALE_PROFILE: RuntimeScaleProfile = 'deep';

export const RUNTIME_SCALE_PROFILE_META: Record<RuntimeScaleProfile, RuntimeScaleProfileMeta> = {
  standard: {
    profile: 'standard',
    label: 'Standard',
    shortLabel: 'Std',
    description: 'Lightweight runs with tight subagent, repair, and time limits.',
    accentClassName: 'text-warn',
    buttonClassName: 'border-ink-700 bg-ink-800 text-warn hover:border-ink-600 hover:bg-ink-700',
    menuItemClassName: 'text-warn hover:bg-ink-850',
  },
  deep: {
    profile: 'deep',
    label: 'Deep',
    shortLabel: 'Deep',
    description: 'Balanced scale for most coding tasks with moderate delegation headroom.',
    accentClassName: 'text-accent-cool',
    buttonClassName: 'border-ink-700 bg-ink-800 text-accent-cool hover:border-ink-600 hover:bg-ink-700',
    menuItemClassName: 'text-accent-cool hover:bg-ink-850',
  },
  massive: {
    profile: 'massive',
    label: 'Massive',
    shortLabel: 'Max',
    description: 'High parallelism and longer wall-clock budget for large multi-file work.',
    accentClassName: 'text-accent-warm',
    buttonClassName: 'border-ink-700 bg-ink-800 text-accent-warm hover:border-ink-600 hover:bg-ink-700',
    menuItemClassName: 'text-accent-warm hover:bg-ink-850',
  },
  full_access_local: {
    profile: 'full_access_local',
    label: 'Full Access',
    shortLabel: 'Full',
    description: 'Maximum local runtime access, delegation depth, and repair headroom.',
    accentClassName: 'text-danger',
    buttonClassName: 'border-ink-700 bg-ink-800 text-danger hover:border-ink-600 hover:bg-ink-700',
    menuItemClassName: 'text-danger hover:bg-ink-800',
  },
};

export function getRuntimeScaleProfileMeta(profile: unknown): RuntimeScaleProfileMeta {
  return RUNTIME_SCALE_PROFILE_META[normalizeRuntimeScaleProfile(profile)];
}

export { RUNTIME_SCALE_PROFILES, normalizeRuntimeScaleProfile };
