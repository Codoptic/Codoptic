import { FREE_ROUTER_MODELS } from '@/lib/agent/utils/provider-models';

/**
 * The model and effort a phone may choose when it starts a run. Kept to the Mac's own options: a phone cannot name a model
 * that the Mac does not offer. Blank means the Mac's default, which is always first.
 */
export const PHONE_MODELS = FREE_ROUTER_MODELS;
export type PhoneModel = (typeof PHONE_MODELS)[number];

export const PHONE_EFFORTS = [
  { id: 'standard', label: 'Quick' },
  { id: 'deep', label: 'Deep' },
  { id: 'massive', label: 'Large' },
] as const;
export type PhoneEffort = (typeof PHONE_EFFORTS)[number]['id'];
