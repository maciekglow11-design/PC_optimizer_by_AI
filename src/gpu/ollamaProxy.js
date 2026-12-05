// Local "fake GPU": Ollama-compatible HTTP API that forwards to a remote GPU endpoint.
// Any tool that talks to localhost:11434 (or configured port) believes GPU is local.

const http = require('http');
const https = require('https');

let server = null;
let cfg = null; // { port, remoteUrl, enabled }

function forward(targetUrl, req, res) {
  const u = new URL(targetUrl);
  const lib = u.protocol === 'https:' ? https : http;
  const proxyReq = lib.request({
    hostname: u.hostname,
    port: u.port || (u.protocol === 'https:' ? 443 : 80),
    path: u.pathname + u.search,
    method: req.method,
    headers: { ...req.headers, host: u.host },
    timeout: 600000,
  }, proxyRes => {
    res.writeHead(proxyRes.statusCode, proxyRes.headers);
    proxyRes.pipe(res);
  });
  proxyReq.on('timeout', () => { proxyReq.destroy(); res.writeHead(504); res.end('upstream timeout'); });
  proxyReq.on('error', e => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Remote GPU unreachable: ${e.message}. Start a rented instance or set remote URL.` }));
    } else res.end();
  });
  req.pipe(proxyReq);
}

function fakeTags(req, res) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ models: [
    { name: 'llama3.3:70b', model: 'llama3.3:70b', size: 0, digest: 'remote', modified_at: new Date().toISOString(), details: { parameter_size: '70B', quantization_level: 'Q4_K_M' } },
    { name: 'qwen2.5:32b', model: 'qwen2.5:32b', size: 0, digest: 'remote', modified_at: new Date().toISOString(), details: { parameter_size: '32B', quantization_level: 'Q4_K_M' } },
    { name: 'sdxl-turbo', model: 'sdxl-turbo', size: 0, digest: 'remote', modified_at: new Date().toISOString(), details: { parameter_size: 'image', quantization_level: 'FP16' } },
  ] }));
}

function status() {
  return { running: !!server, port: cfg?.port || null, remoteUrl: cfg?.remoteUrl || null };
}

function start(options) {
  stop();
  cfg = { port: options.port || 11435, remoteUrl: options.remoteUrl || null, enabled: true };
  server = http.createServer((req, res) => {
    const url = req.url || '/';
    // Ollama-compatible discovery endpoints — local answers
    if (req.method === 'GET' && (url === '/' || url === '/api/version')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ version: '0.5.0-borrowed', proxy: true, remote: cfg.remoteUrl }));
      return;
    }
    if (req.method === 'GET' && url.startsWith('/api/tags')) { fakeTags(req, res); return; }
    if (req.method === 'GET' && url.startsWith('/api/ps')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [] }));
      return;
    }
    if (!cfg.remoteUrl) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'No remote GPU configured. Rent an instance in GPU Cloud or set remote URL in Settings.' }));
      return;
    }
    const target = cfg.remoteUrl.replace(/\/$/, '') + url;
    forward(target, req, res);
  });
  server.on('error', () => {});
  server.listen(cfg.port, '127.0.0.1', () => console.log(`[gpu-proxy] Ollama-compatible API on http://127.0.0.1:${cfg.port}`));
  return status();
}

function stop() {
  if (server) { try { server.close(); } catch {} server = null; }
  return status();
}

function configure(opts) {
  if (server) return start({ port: opts.port || cfg?.port, remoteUrl: opts.remoteUrl ?? cfg?.remoteUrl });
  cfg = { ...(cfg || {}), ...opts };
  return status();
}

module.exports = { start, stop, status, configure };
