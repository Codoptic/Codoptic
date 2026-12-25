/**
 * The program a browser starts for the Codoptic extension, and for no other extension or page (the browser checks the
 * extension's id). It passes messages between the browser and Codoptic through a private file socket: no network port
 * is opened. Arguments: the socket's path. It reads nothing else and keeps nothing.
 */
import net from 'node:net';

const socketPath = process.argv[2];
let socket = null;
let line = '';
let buffer = Buffer.alloc(0);
const toBrowser = (message) => {
  const body = Buffer.from(JSON.stringify(message));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([head, body]));
};
function dial() {
  const next = net.connect(socketPath);
  next.setEncoding('utf8');
  next.on('connect', () => { socket = next; line = ''; toBrowser({ host: 'online' }); });
  next.on('data', (chunk) => {
    line += chunk;
    for (let end = line.indexOf('\n'); end >= 0; end = line.indexOf('\n')) {
      const text = line.slice(0, end);
      line = line.slice(end + 1);
      if (text) try { toBrowser(JSON.parse(text)); } catch { /* not a message */ }
    }
  });
  next.on('error', () => undefined);
  next.on('close', () => {
    if (socket) toBrowser({ host: 'offline' });
    socket = null;
    setTimeout(dial, 2_000);
  });
}
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
    const size = buffer.readUInt32LE(0);
    socket?.write(`${buffer.subarray(4, 4 + size).toString('utf8')}\n`);
    buffer = buffer.subarray(4 + size);
  }
});
// The browser closed, or the extension was removed.
process.stdin.on('end', () => process.exit(0));
process.stdout.on('error', () => process.exit(0));
dial();
