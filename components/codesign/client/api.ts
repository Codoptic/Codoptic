/** Calls to the Codesign routes. A network failure throws; a refusal comes back as a result with its status. */
import type { DesignSummary } from '@/lib/codesign/store';
import type { ChangeRequest, ChangeResult, Design } from '@/lib/codesign/types';

export interface Reply<T> { status: number; body: T }

async function call<T>(path: string, init?: RequestInit): Promise<Reply<T>> {
  const res = await fetch(`/api/codesign${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...init?.headers } });
  const body = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, body };
}

export const listDesigns = () => call<{ designs: DesignSummary[] }>('');
export const createDesign = (input: { title?: string; kind: string }) => call<{ design: Design }>('', { method: 'POST', body: JSON.stringify(input) });
export const getDesign = (id: string) => call<{ design: Design } | { error: string }>(`/${id}`);
export const sendChange = (id: string, request: ChangeRequest) => call<ChangeResult>(`/${id}/change`, { method: 'POST', body: JSON.stringify(request) });
export const undo = (id: string, requestId: string) => call<ChangeResult>(`/${id}/undo`, { method: 'POST', body: JSON.stringify({ who: 'person', requestId }) });
export const redo = (id: string, requestId: string) => call<ChangeResult>(`/${id}/redo`, { method: 'POST', body: JSON.stringify({ who: 'person', requestId }) });
