/** A run id as a portable folder name: run ids contain ":", which Windows paths reject. */
export function runFolderName(runId: string): string {
  return runId.replace(/[^A-Za-z0-9._-]+/g, '-');
}
