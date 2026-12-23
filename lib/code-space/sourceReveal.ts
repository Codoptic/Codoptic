/**
 * A line to show once its file is open in the editor. The workspace asks for it after opening the file; the editor
 * shows it when that file is the active tab and clears it. Kept outside React so a request made before the editor
 * mounts is still there when it does.
 */
export interface PendingReveal {
  file: string;
  line: number;
}

let pending: PendingReveal | null = null;

export function requestReveal(request: PendingReveal): void {
  pending = request;
}

export function getPendingReveal(): PendingReveal | null {
  return pending;
}

export function clearPendingReveal(): void {
  pending = null;
}
