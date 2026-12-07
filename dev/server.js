// Engdoc.ai · local dev server (only for testing on your own computer)
//   GEMINI_API_KEY=your_key node dev/server.js   →   http://localhost:3000
// It serves the static app and runs the same serverless functions that Vercel
// runs in production, so /api/gemini and /api/live behave exactly the same.
// On the phone: open http://YOUR-PC-IP:3000 — microphone works on https or
// localhost only, so use a tunnel (ngrok/cloudflared) for phone testing.
// © English Doctor
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT || 3000);
const TYPES = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.webmanifest':'application/manifest+json','.png':'image/png','.svg':'image/svg+xml','.ico':'image/x-icon'};

const api = {
  '/api/gemini': require(path.join(ROOT, 'api/gemini.js')),
  '/api/live': require(path.join(ROOT, 'api/live.js'))
};

function shim(res) {
  res.status = c => { res.statusCode = c; return res; };
  res.json = o => { res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify(o)); return res; };
  return res;
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const fn = api[url.pathname];
  if (fn) {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 2e6) req.destroy(); });
    req.on('end', () => {
      try { req.body = body ? JSON.parse(body) : undefined; } catch (e) { req.body = null; }
      shim(res);
      Promise.resolve(fn(req, res)).catch(e => { console.error(e); if (!res.writableEnded) res.status(500).json({error: 'dev_server'}); });
    });
    return;
  }
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  let file = path.join(ROOT, p);
  // index.html links /icons/... but the repo keeps the icons at the root.
  if (!fs.existsSync(file) && p.startsWith('/icons/')) file = path.join(ROOT, p.replace('/icons/', '/'));
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.statusCode = 404; res.end('Not found'); return; }
  res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Permissions-Policy', 'microphone=(self)');
  fs.createReadStream(file).pipe(res);
}).listen(PORT, '0.0.0.0', () => {
  console.log(`Engdoc.ai dev server → http://localhost:${PORT}`);
  console.log(process.env.GEMINI_API_KEY ? 'GEMINI_API_KEY is set: AI calls are live.' : 'No GEMINI_API_KEY: AI endpoints will answer "no_key".');
});
