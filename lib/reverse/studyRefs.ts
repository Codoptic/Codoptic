/** A study a conversation holds: a spec the reverse tools accepted, identified by its target and its file name. */
export interface StudyRef {
  target: string;
  spec: string;
  title: string;
}

interface ToolCallLike {
  name: string;
  status: string;
  summary?: string;
  input?: unknown;
  output?: unknown;
}

/** The studies a conversation's accepted reverse_spec calls produced, read from the result line "Study: <target>/<id>". */
export function studyRefsFromToolCalls(calls: ReadonlyArray<ToolCallLike>): StudyRef[] {
  const refs: StudyRef[] = [];
  for (const call of calls) {
    if (call.name !== 'reverse_spec' || call.status !== 'success') continue;
    const text = typeof call.output === 'string' ? call.output : JSON.stringify(call.output ?? '');
    const found = /Study: (t_[0-9a-f]{12})\/([0-9A-Za-z-]{10,40})/.exec(text);
    if (!found) continue;
    const input = call.input && typeof call.input === 'object' ? (call.input as { title?: unknown }) : {};
    const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 120) : 'Reverse engineering spec';
    refs.push({ target: found[1]!, spec: found[2]!, title });
  }
  return refs;
}
