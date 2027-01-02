import { mkdtemp } from 'node:fs/promises';

/**
 * A probe runs with no network, and on macOS that closes this computer's own ports too: every probe that started the project's server
 * ended in "listen EPERM", so no route of a backend could be checked (2 January 2027). Here a port is a socket in a folder of the
 * probe's own. `listen(3000)` and `fetch('http://localhost:3000')` work between parts of one probe, and a database or a server that
 * really listens on this computer cannot be reached, which opening the real ports would have allowed. Linux needs none of this: with
 * the network taken away it still has a loopback of its own.
 */

/** A short path: a socket's may have 104 characters, and the temporary folder of macOS takes up most of them. */
export const socketFolder = (): Promise<string | null> => (process.platform === 'darwin' ? mkdtemp('/private/tmp/cs-') : Promise.resolve(null));

/** Part of the helper that every JavaScript probe loads first. */
export const PORTS_SCRIPT = `import net from 'node:net';
import { existsSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
if (process.env.CODOPTIC_SOCKETS && !net.Server.prototype.codopticPorts) {
  net.Server.prototype.codopticPorts = true;
  const here = /^(?:localhost|127(?:\\.\\d+){3}|0\\.0\\.0\\.0|::1?|::ffff:127\\.0\\.0\\.1|\\[::1?\\])$/i;
  const at = (port) => process.env.CODOPTIC_SOCKETS + '/' + port;
  const listen = net.Server.prototype.listen;
  const connect = net.Socket.prototype.connect;
  let free = 40000;
  net.Server.prototype.listen = function (...args) {
    const given = args[0] && typeof args[0] === 'object' ? args[0] : null;
    if (given ? given.path || given.fd !== undefined || given._handle : typeof args[0] === 'string' && !/^\\d+$/.test(args[0])) return listen.apply(this, args);
    let port = Number(given ? given.port : typeof args[0] === 'function' ? 0 : args[0]) || 0;
    if (!port) { do free += 1; while (existsSync(at(free))); port = free; }
    this.address = () => this.listening ? { address: '127.0.0.1', family: 'IPv4', port } : null;
    if (!this.codopticSeen) {
      this.codopticSeen = true;
      this.prependListener('connection', (socket) => Object.defineProperties(socket, { remoteAddress: { value: '127.0.0.1', configurable: true }, remoteFamily: { value: 'IPv4', configurable: true }, localPort: { value: port, configurable: true } }));
    }
    const done = args.find((item) => typeof item === 'function');
    return listen.call(this, { path: at(port) }, ...(done ? [done] : []));
  };
  net.Socket.prototype.connect = function (...args) {
    const list = Array.isArray(args[0]) ? args[0] : args;
    const given = list[0] && typeof list[0] === 'object' ? list[0] : null;
    const port = Number(given ? given.port : list[0]);
    const host = given ? given.host ?? given.hostname : typeof list[1] === 'string' ? list[1] : undefined;
    if (!port || (given && given.path) || (host && !here.test(host))) return connect.apply(this, args);
    if (!existsSync(at(port))) {
      process.nextTick(() => this.destroy(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:' + port), { code: 'ECONNREFUSED', syscall: 'connect', address: '127.0.0.1', port })));
      return this;
    }
    const done = list.find((item) => typeof item === 'function');
    return connect.call(this, { path: at(port) }, ...(done ? [done] : []));
  };
  syncBuiltinESMExports();
}
`;
