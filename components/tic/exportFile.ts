/**
 * Fetches Tic's export from the route the screen already uses (the Mac's or the phone's) and saves it as a file.
 * Returns null when it was saved, else a line the person can read.
 */
export async function downloadTicExport(endpoint: string, ticId: string): Promise<string | null> {
  let response: Response;
  try {
    response = await fetch(`${endpoint}?tic=${encodeURIComponent(ticId)}&export=1`, { cache: 'no-store' });
  } catch {
    return "Can't reach Tic just now.";
  }
  if (response.status === 401) return 'Unlock Codoptic to go on.';
  if (!response.ok) return 'The export could not be made. Try again.';
  const fileName = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')?.[1] ?? 'tic-export.md';
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
  return null;
}
