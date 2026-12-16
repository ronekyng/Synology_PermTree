// Local preview of the DSM setup: serves ui/www statically and runs
// `permtree -cgi` for ui/api.cgi, exactly like DSM's web server would.
//
//   node tools/cgi-server.mjs [port] [binary]
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const port = Number(process.argv[2] || 8300);
const binary = process.argv[3] || 'build/permtree.exe';
const PREFIX = '/webman/3rdparty/permtree/';
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

function serveFile(res, file) {
  return stat(file).then(async (st) => {
    if (st.isDirectory()) throw new Error('dir');
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(body);
  });
}

function runCGI(req, res, query) {
  return new Promise(async (resolve) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);

    const env = {
      ...process.env,
      REQUEST_METHOD: req.method,
      QUERY_STRING: query,
      SCRIPT_NAME: PREFIX + 'api.cgi',
      CONTENT_TYPE: req.headers['content-type'] || '',
      CONTENT_LENGTH: String(body.length),
      REMOTE_ADDR: '127.0.0.1',
      HTTP_HOST: req.headers.host || '',
      SERVER_PROTOCOL: 'HTTP/1.1',
      PERMTREE_DEMO_FILE: process.env.PERMTREE_DEMO_FILE || '',
    };
    for (const [k, v] of Object.entries(req.headers)) {
      env['HTTP_' + k.toUpperCase().replace(/-/g, '_')] = String(v);
    }

    const child = spawn(binary, ['-mode', 'demo', '-cgi'], { env });
    const out = [];
    const errs = [];
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => errs.push(d));
    child.on('close', () => {
      if (errs.length) process.stderr.write(Buffer.concat(errs));
      const raw = Buffer.concat(out).toString('utf8');
      const sep = raw.indexOf('\r\n\r\n');
      if (sep < 0) {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end('bad CGI output:\n' + raw);
        return resolve();
      }
      const head = raw.slice(0, sep).split('\r\n');
      const headers = {};
      let status = 200;
      for (const line of head) {
        const m = line.match(/^([^:]+):\s*(.*)$/);
        if (!m) continue;
        if (m[1].toLowerCase() === 'status') status = parseInt(m[2], 10) || 200;
        else headers[m[1]] = m[2];
      }
      res.writeHead(status, headers);
      res.end(raw.slice(sep + 4));
      resolve();
    });
    child.stdin.end(body);
  });
}

createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');

  if (u.pathname === PREFIX + 'api.cgi') {
    await runCGI(req, res, u.search.slice(1));
    return;
  }

  let rel;
  if (u.pathname.startsWith(PREFIX + 'www/')) rel = join('web', u.pathname.slice((PREFIX + 'www/').length));
  else if (u.pathname.startsWith(PREFIX)) rel = join('spk/ui', u.pathname.slice(PREFIX.length));
  else {
    res.writeHead(404).end('not found');
    return;
  }

  const file = normalize(rel);
  try {
    await serveFile(res, file);
  } catch {
    res.writeHead(404).end('not found: ' + u.pathname);
  }
}).listen(port, '127.0.0.1', () => {
  console.log(`DSM-like preview: http://127.0.0.1:${port}${PREFIX}www/index.html`);
});
