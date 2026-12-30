/**
 * Plans one change on the screen: applies it to a copy at once, so the person sees it now, and makes the request the server
 * will apply to its own copy. Pure. The base is the revision the copy was made from, so the server can refuse a clash.
 */
import { applyOps } from '@/lib/codesign/ops';
import type { ChangeRequest, Design, DesignOp } from '@/lib/codesign/types';

export type Plan =
  | { ok: true; next: Design; applied: DesignOp[]; request: ChangeRequest }
  | { ok: false; detail: string };

export function planChange(design: Design, ops: DesignOp[], requestId: string, label?: string, merge?: string): Plan {
  const outcome = applyOps(design, ops);
  if (!outcome.ok) return { ok: false, detail: outcome.detail };
  return {
    ok: true,
    next: outcome.design,
    applied: outcome.applied,
    request: { base: design.revision, by: 'person', ops: outcome.applied, label, requestId, ...(merge ? { merge } : {}) },
  };
}

/** A new id for each request, so a retry is never applied twice. */
export function newRequestId(): string {
  return globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 32);
}
