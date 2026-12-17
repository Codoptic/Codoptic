/**
 * Clip long command output to head + tail instead of head only. A failing test run or compiler
 * prints its summary and the failing assertion at the end; keeping only the first 24k characters
 * showed the model the passing noise and hid the failure (Cline and OpenCode both keep the tail).
 * The full text stays available through the artifact the caller names in the notice.
 */
export function clipHeadTail(output: string, max: number, artifactId: string, headShare = 0.3): string {
  if (output.length <= max) return output;
  const headLen = Math.floor(max * headShare);
  const tailLen = max - headLen;
  // Cut on line boundaries where one is near, so a line is not split mid-token.
  const headCut = output.lastIndexOf('\n', headLen);
  const head = output.slice(0, headCut > headLen * 0.5 ? headCut : headLen);
  const tailStart = output.length - tailLen;
  const tailCut = output.indexOf('\n', tailStart);
  const tail = output.slice(tailCut >= 0 && tailCut - tailStart < tailLen * 0.5 ? tailCut + 1 : tailStart);
  const omitted = output.length - head.length - tail.length;
  return `${head}\n…[${omitted} characters omitted from the middle; read full output via read_artifact id=${artifactId}]…\n${tail}`;
}
