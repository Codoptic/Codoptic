/** Asks the export route for one file. A cancelled request resolves as cancelled; a refusal comes back with its plain message. */
import { isExportFormat, type ExportFormatId } from './formats';

export type ExportOutcome =
  | { ok: true; blob: Blob; filename: string; notes: string[] }
  | { ok: false; cancelled: boolean; error: string };

/** The file name from Content-Disposition, preferring the UTF-8 form. Falls back to a plain name. */
export function fileNameFromDisposition(value: string | null, fallback: string): string {
  if (!value) return fallback;
  const utf = /filename\*=UTF-8''([^;]+)/i.exec(value);
  if (utf) {
    try {
      return decodeURIComponent(utf[1]!.trim());
    } catch {
      return fallback;
    }
  }
  const plain = /filename="([^"]+)"/i.exec(value);
  return plain ? plain[1]! : fallback;
}

/** The notes the server put in X-Export-Notes. Anything that is not a list of text is ignored. */
export function notesFromHeader(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(decodeURIComponent(value));
    return Array.isArray(parsed) ? parsed.filter((n): n is string => typeof n === 'string') : [];
  } catch {
    return [];
  }
}

export async function requestExport(designId: string, format: ExportFormatId, boards: string[] | undefined, signal?: AbortSignal): Promise<ExportOutcome> {
  if (!isExportFormat(format)) return { ok: false, cancelled: false, error: 'Choose one of the export formats.' };
  try {
    const res = await fetch(`/api/codesign/${designId}/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(boards && boards.length > 0 ? { format, boards } : { format }),
      signal,
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: unknown };
      if (res.status === 499) return { ok: false, cancelled: true, error: 'The export was cancelled.' };
      return { ok: false, cancelled: false, error: typeof body.error === 'string' ? body.error : 'The export could not be made. Try again.' };
    }
    const blob = await res.blob();
    return {
      ok: true,
      blob,
      filename: fileNameFromDisposition(res.headers.get('Content-Disposition'), `Codesign.${format === 'html' ? 'html' : 'file'}`),
      notes: notesFromHeader(res.headers.get('X-Export-Notes')),
    };
  } catch (error) {
    if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
      return { ok: false, cancelled: true, error: 'The export was cancelled.' };
    }
    return { ok: false, cancelled: false, error: 'Could not reach Codoptic. Check that it is running on this Mac, then try again.' };
  }
}
