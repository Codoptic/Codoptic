/**
 * The sub-agents a Grok Build session started, from the root of its conversation state. `meta.json` names no parent, but the root
 * (`latestRootBlobIdHex`) is a protobuf whose field 30 maps each tool call to a sub-agent run, whose field 2 is the sub-agent's id.
 * Only ids are taken out of it. Anything that does not read as that shape gives nothing, never a guess.
 */

const RUNS = 30;
const ENTRY_VALUE = 2;
const SUBAGENT_ID = 2;
const AGENT_ID = /^(?:task-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The length-delimited fields of one message with the given number. Throws on bytes that are not a message. */
function fieldsOf(data: Uint8Array, wanted: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  let at = 0;
  const varint = (): number => {
    let value = 0;
    let scale = 1;
    for (;;) {
      const byte = data[at++];
      if (byte === undefined) throw new Error('cut short');
      value += (byte & 127) * scale;
      if (byte < 128) return value;
      scale *= 128;
    }
  };
  while (at < data.length) {
    const tag = varint();
    const wire = tag % 8;
    if (wire === 0) varint();
    else if (wire === 1) at += 8;
    else if (wire === 5) at += 4;
    else if (wire === 2) {
      const length = varint();
      if (at + length > data.length) throw new Error('cut short');
      if (Math.floor(tag / 8) === wanted) out.push(data.subarray(at, at + length));
      at += length;
    } else throw new Error('not a message');
  }
  return out;
}

export function subagentIds(state: Uint8Array): string[] {
  try {
    return fieldsOf(state, RUNS)
      .flatMap((entry) => fieldsOf(entry, ENTRY_VALUE))
      .flatMap((run) => fieldsOf(run, SUBAGENT_ID))
      .map((id) => Buffer.from(id).toString('utf8'))
      .filter((id) => AGENT_ID.test(id));
  } catch {
    return [];
  }
}
