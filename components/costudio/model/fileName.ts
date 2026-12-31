/** The name a saved film gets: its title, its shape, and draft when it is a draft. Characters a file name cannot hold are left out. */
export function exportFileName(title: string, job: { format: string; draft: boolean }): string {
  const clean = title.replace(/[\\/:*?"<>|\n\r\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Film';
  const shape = job.format.replace(':', 'x');
  return `${clean} ${shape}${job.draft ? ' draft' : ''}.mp4`;
}
