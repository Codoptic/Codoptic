/** A run id as a portable folder name: run ids contain ":", which Windows paths reject. */
export function runFolderName(runId: string): string {
  // A leading dot would name a parent ("..") or the folder itself ("."), so leading dots become "_" (audit T-R1).
  return runId.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^\.+/, '_');
}
