// Beast Mesh — LAN peer discovery + capability server.
// UDP broadcast HELLO every few seconds; HTTP API on port for status/tasks.
// Auth: shared mesh token (x-beast-token). Guard: IP allowlist + task rate limit.

const dgram = require('dgram');
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');
const { app } = require('electron');

const DISCOVERY_PORT = 17891;
const API_PORT = 17890;
const HELLO_INTERVAL = 4000;

let udp = null, server = null, helloTimer = null;
let peers = new Map(); // id -> peer info
let cfg = null;

function dir() { return app.getPath('userData'); }
function cfgFile() { return path.join(dir(), 'beast-mesh.json'); }

function loadCfg() {
  try { cfg = JSON.parse(fs.readFileSync(cfgFile(), 'utf8')); } catch { cfg = {}; }
  if (!cfg.token) { cfg.token = crypto.randomBytes(16).toString('hex'); saveCfg(); }
  cfg.shareEnabled = !!cfg.shareEnabled;
  cfg.allowlist = Array.isArray(cfg.allowlist) ? cfg.allowlist : [];
  cfg.maxTasksPerMin = cfg.maxTasksPerMin || 30;
  cfg.hostname = os.hostname();
  return cfg;
}
function saveCfg() { try { fs.mkdirSync(dir(), { recursive: true }); fs.writeFileSync(cfgFile(), JSON.stringify(cfg, null, 2)); } catch {} }

function detectGpu() {
  try {
    const enc = Buffer.from('Get-CimInstance Win32_VideoController | Select-Object Name,@{n="VRAMGB";e={[math]::Round($_.AdapterRAM/1GB,1)}} | ConvertTo-Json -Compress', 'utf16le').toString('base64');
    const out = execSync(`powershell -NoProfile -EncodedCommand ${enc}`, { encoding: 'utf8', timeout: 10000 }).trim();
    const arr = JSON.parse(out);
    const list = Array.isArray(arr) ? arr : [arr];
    const best = list.sort((a, b) => (b.VRAMGB || 0) - (a.VRAMGB || 0))[0];
    return { name: best?.Name || 'unknown', vramGB: best?.VRAMGB || 0, count: list.length };
  } catch { return { name: 'unknown', vramGB: 0, count: 0 }; }
}

let gpuInfo = { name: 'unknown', vramGB: 0, count: 0 };
const machineId = crypto.createHash('sha1').update(os.hostname() + os.userInfo().username).digest('hex').slice(0, 12);

function caps() {
  return {
    ollama: true,       // can accept Ollama-style tasks if upstream configured
    echo: true,
    render: gpuInfo.vramGB >= 8,
    stream: false,      // game streaming requires Sunshine host — marked as capable only if user enables
    shareEnabled: cfg.shareEnabled,
  };
}

function helloPacket() {
  return JSON.stringify({
    v: 1, type: 'BEAST_HELLO', id: machineId,
    name: os.hostname(), gpu: gpuInfo.name, vramGB: gpuInfo.vramGB,
    caps: caps(), ts: Date.now(),
  });
}

/* ---- HTTP task API (peers call this) ---- */
const taskLog = []; // {at, from, type}
function rateOk(ip) {
  const now = Date.now();
  while (taskLog.length && now - taskLog[0].at > 60000) taskLog.shift();
  const mine = taskLog.filter(e => e.from === ip);
  if (mine.length >= cfg.maxTasksPerMin) return false;
  taskLog.push({ at: now, from: ip });
  return true;
}
function ipAllowed(ip) {
  if (!cfg.allowlist.length) return true;
  return cfg.allowlist.includes(ip);
}

function startApi() {
  server = http.createServer((req, res) => {
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const ip = req.socket.remoteAddress?.replace(/^::ffff:/, '');
    if (!ipAllowed(ip)) return send(403, { error: 'IP not in allowlist' });
    if (req.headers['x-beast-token'] !== cfg.token) return send(401, { error: 'bad token' });

    if (req.method === 'GET' && req.url === '/beast/status') {
      return send(200, { id: machineId, name: os.hostname(), gpu: gpuInfo, caps: caps(), peers: peers.size, uptime: process.uptime() });
    }
    if (req.method === 'POST' && req.url === '/beast/ping') {
      const t0 = Date.now();
      let body = '';
      req.on('data', d => body += d);
      req.on('end', () => {
        let rtt = null;
        try { const j = JSON.parse(body); if (j.t0) rtt = Date.now() - j.t0; } catch {}
        send(200, { ok: true, rtt, name: os.hostname(), gpu: gpuInfo });
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/beast/task') {
      if (!rateOk(ip)) return send(429, { error: 'rate limit' });
      let body = '';
      req.on('data', d => body += d);
      req.on('end', () => {
        try {
          const job = JSON.parse(body);
          if (!cfg.shareEnabled) return send(503, { error: 'sharing disabled on this host' });
          // MVP task types: echo, hostinfo, ollama_passthrough (requires local ollama)
          if (job.type === 'echo') return send(200, { ok: true, echo: job.payload, from: machineId });
          if (job.type === 'hostinfo') return send(200, { ok: true, host: { name: os.hostname(), gpu: gpuInfo, cpus: os.cpus().length, ramGB: Math.round(os.totalmem() / 107e9 * 10) / 10, platform: os.platform() } });
          if (job.type === 'ollama_generate' && cfg.localOllamaUrl) {
            // forward to host's own Ollama if configured
            const u = new URL(cfg.localOllamaUrl.replace(/\/$/, '') + '/api/generate');
            const lib = u.protocol === 'https:' ? require('https') : require('http');
            const preq = lib.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers: { 'Content-Type': 'application/json' }, timeout: 300000 }, pres => {
              let out = '';
              pres.on('data', d => out += d);
              pres.on('end', () => send(200, { ok: true, upstream: pres.statusCode, body: out.slice(0, 100000) }));
            });
            preq.on('error', e => send(502, { error: String(e) }));
            preq.write(JSON.stringify(job.payload || {}));
            preq.end();
            return;
          }
          return send(400, { error: 'unsupported task type or missing upstream' });
        } catch (e) { send(400, { error: String(e) }); }
      });
      return;
    }
    send(404, { error: 'not found' });
  });
  server.on('error', () => {});
  server.listen(API_PORT, '0.0.0.0');
}

/* ---- discovery ---- */
function startDiscovery() {
  udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  udp.on('message', (msg, rinfo) => {
    try {
      const j = JSON.parse(msg);
      if (j.type !== 'BEAST_HELLO' || j.id === machineId) return;
      const prev = peers.get(j.id);
      peers.set(j.id, { ...j, ip: rinfo.address, lastSeen: Date.now(), rtt: prev?.rtt });
    } catch {}
  });
  udp.on('error', () => {});
  udp.bind(DISCOVERY_PORT, () => {
    try { udp.setBroadcast(true); } catch {}
  });
  helloTimer = setInterval(() => {
    const pkt = Buffer.from(helloPacket());
    try { udp.send(pkt, 0, pkt.length, DISCOVERY_PORT, '255.255.255.255'); } catch {}
    // also unicast to known peers (some networks block broadcast)
    for (const p of peers.values()) {
      try { udp.send(pkt, 0, pkt.length, DISCOVERY_PORT, p.ip); } catch {}
    }
  }, HELLO_INTERVAL);
  helloTimer.unref?.();
}

async function pingPeer(peer) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const req = http.request({
      hostname: peer.ip, port: API_PORT, path: '/beast/ping', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-beast-token': cfg.token },
      timeout: 2500,
    }, res => {
      let b = '';
      res.on('data', d => b += d);
      res.on('end', () => {
        try { const j = JSON.parse(b); resolve({ ...peer, rtt: j.rtt ?? (Date.now() - t0), reachable: res.statusCode === 200 }); }
        catch { resolve({ ...peer, rtt: Date.now() - t0, reachable: false }); }
      });
    });
    req.on('error', () => resolve({ ...peer, rtt: null, reachable: false }));
    req.on('timeout', () => { req.destroy(); resolve({ ...peer, rtt: null, reachable: false }); });
    req.end(JSON.stringify({ t0 }));
  });
}

function status() {
  // prune stale peers (>30s)
  const now = Date.now();
  for (const [id, p] of peers) if (now - p.lastSeen > 30000) peers.delete(id);
  return {
    machineId, hostname: os.hostname(), gpu: gpuInfo,
    shareEnabled: cfg.shareEnabled, token: cfg.token,
    allowlist: cfg.allowlist, maxTasksPerMin: cfg.maxTasksPerMin,
    localOllamaUrl: cfg.localOllamaUrl || '',
    apiPort: API_PORT, discoveryPort: DISCOVERY_PORT,
    peers: [...peers.values()].map(p => ({ ...p, ageSec: Math.round((now - p.lastSeen) / 1000) })),
  };
}

function setConfig(patch) {
  Object.assign(cfg, patch);
  saveCfg();
  return status();
}

async function pingAll() {
  const results = await Promise.all([...peers.values()].map(pingPeer));
  // update rtt in peers map
  for (const r of results) if (peers.has(r.id)) peers.get(r.id).rtt = r.rtt;
  return results;
}

async function dispatchTask(peerId, job) {
  const peer = peers.get(peerId);
  if (!peer) throw new Error('peer not found');
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(job);
    const req = http.request({
      hostname: peer.ip, port: API_PORT, path: '/beast/task', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), 'x-beast-token': cfg.token },
      timeout: 300000,
    }, res => {
      let b = '';
      res.on('data', d => b += d);
      res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(b) }); } catch { resolve({ status: res.statusCode, body: b }); } });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.write(data); req.end();
  });
}

function init() {
  loadCfg();
  gpuInfo = detectGpu(); // deferred — avoids blocking startup
  startApi();
  try { startDiscovery(); } catch {}
}
function shutdown() {
  if (helloTimer) clearInterval(helloTimer);
  try { udp?.close(); } catch {}
  try { server?.close(); } catch {}
}

module.exports = { init, shutdown, status, setConfig, pingAll, dispatchTask, machineId, get gpuInfo() { return gpuInfo; } };
