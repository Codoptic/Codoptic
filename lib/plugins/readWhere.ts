// Read by the page itself, so nothing here may import a server file (lib/__tests__/clientBoundary.test.ts checks it).

/** What the "Add by address or command" box means by its text: an address, a command, or a mistake to fix first. */
export type WhereAsked = { kind: 'address'; url: string } | { kind: 'command'; command: string } | { kind: 'problem'; says: string };

/** A file name with one of these endings is a program, not a host (`server.js`, `tool.py`), even though it has a dot. */
const FILE_ENDINGS = new Set(['js', 'mjs', 'cjs', 'ts', 'py', 'sh', 'exe', 'bin', 'json', 'rb', 'go', 'rs', 'jar', 'pl', 'php', 'md', 'txt']);
/** A dotted IPv4 address, with an optional port and path. Loopback and private addresses are reached over http, others over https. */
const IPV4 = /^(\d{1,3}(?:\.\d{1,3}){3})(?::\d{1,5})?(?:\/\S*)?$/;
/** A bracketed IPv6 address, with an optional port and path (`[::1]:3000/mcp`). */
const IPV6 = /^\[([0-9a-f:.]+)\](?::\d{1,5})?(?:\/\S*)?$/i;
const HOST = /^(?:localhost|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+([a-z]{2,63}))(:\d{1,5})?(\/\S*)?$/i;

/** http for loopback (127.x) and private (10.x, 192.168.x, 172.16-31.x, 169.254.x) IPv4 addresses; https otherwise. */
function schemeForIPv4(address: string): 'http' | 'https' {
  const [a, b] = address.split('.').map(Number);
  if (a === 127 || a === 10 || a === 169 && b === 254 || a === 192 && b === 168 || a === 172 && b !== undefined && b >= 16 && b <= 31) return 'http';
  return 'https';
}

/** http for loopback (::1), link-local (fe80::/10) and unique-local (fc00::/7) IPv6 addresses; https otherwise. */
function schemeForIPv6(address: string): 'http' | 'https' {
  const value = address.toLowerCase();
  if (value === '::1' || value.startsWith('fe80:') || value.startsWith('fc') || value.startsWith('fd')) return 'http';
  return 'https';
}

/**
 * Reads the box by its text (audit A3 F2). A full address is taken as it is. A host with no scheme (`mcp.notion.com/mcp`) is an
 * address with https:// put in front (http:// for localhost). A mistyped scheme (`htps://`) is a problem to fix, named in words.
 * Anything else is a command, checked as one by commandProblem.
 */
export function readWhere(input: string): WhereAsked {
  const text = input.trim();
  if (/^https?:\/\//i.test(text)) return { kind: 'address', url: text };
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text);
  if (scheme) return { kind: 'problem', says: `Start it with https:// (it starts with ${scheme[1]}://).` };
  const v4 = IPV4.exec(text);
  if (v4) return { kind: 'address', url: `${schemeForIPv4(v4[1] ?? '')}://${text}` };
  const v6 = IPV6.exec(text);
  if (v6) return { kind: 'address', url: `${schemeForIPv6(v6[1] ?? '')}://${text}` };
  const host = HOST.exec(text);
  if (host && !(host[1] !== undefined && FILE_ENDINGS.has(host[1].toLowerCase()) && !host[2] && !host[3])) {
    const local = /^localhost(?::|\/|$)/i.test(text);
    return { kind: 'address', url: `${local ? 'http' : 'https'}://${text}` };
  }
  return { kind: 'command', command: text };
}
