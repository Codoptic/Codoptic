/**
 * Another agent names files by their full place on disk, which here is often a copy of the project in a hidden folder, and
 * links to them with file://. In the person's words the file is `src/a.ts`, and only that opens.
 */
export class ProjectPaths {
  private readonly names: string[];
  private held = '';

  constructor(root: string) {
    const folder = root.replace(/\/+$/, '');
    this.names = Array.from(new Set([`file://${encodeURI(folder)}/`, `file://${folder}/`, `${folder}/`]));
  }

  whole(text: string): string {
    return this.names.reduce((out, name) => out.split(name).join(''), text);
  }

  /** The part of a streamed text that can be shown now: a path may be cut in two by the stream. */
  push(text: string): string {
    const all = this.whole(this.held + text);
    let keep = 0;
    for (const name of this.names) {
      for (let size = Math.min(name.length - 1, all.length); size > keep; size -= 1) {
        if (name.startsWith(all.slice(-size))) keep = size;
      }
    }
    this.held = keep ? all.slice(-keep) : '';
    return keep ? all.slice(0, -keep) : all;
  }

  /** What was held back, once nothing more follows it. */
  rest(): string {
    const { held } = this;
    this.held = '';
    return held;
  }
}
