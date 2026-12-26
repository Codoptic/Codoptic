// A tiny local site for the screen check tests. It prints its address the way a dev server does, on a free port.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const root = __dirname;
const server = http.createServer((request, response) => {
  const name = request.url === '/' ? 'index.html' : decodeURIComponent(request.url.split('?')[0]).replace(/^\//, '');
  const file = path.join(root, name);
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    response.writeHead(404, { 'content-type': 'text/plain' });
    response.end('not found');
    return;
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(fs.readFileSync(file));
});
server.listen(0, () => {
  console.log(`  Local:   http://localhost:${server.address().port}/`);
});
