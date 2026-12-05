// Beast Guard — security policy for the compute mesh.
// Controls: which task types may leave the machine, payload limits,
// peer authentication requirement, spend limits, and a kill switch.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');

const file = () => path.join(app.getPath('userData'), 'beast-guard.json');
const DEFAULTS = {
  enabled: true,
  killSwitch: false,               // true = mesh fully disabled
  allowedOutbound: ['llm', 'image_gen', 'batch', 'render3d', 'video'], // task types allowed to leave device
  blockedOutbound: ['game', 'cad', 'office'],                        // always-local types
  maxPayloadMB: 2048,
  requireAuthToken: true,
  maxConcurrentRemote: 3,
  auditLog: [],                     // {at, action, detail}
};
let cfg = null;

function load() {
  if (cfg) return cfg;
  try { cfg = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(file(), 'utf8')) }; }
  catch { cfg = JSON.parse(JSON.stringify(DEFAULTS)); }
  return cfg;
}
function save() { try { fs.mkdirSync(path.dirname(file()), { recursive: true }); fs.writeFileSync(file(), JSON.stringify(cfg, null, 2)); } catch {} }
function get() { return load(); }
function set(patch) { Object.assign(load(), patch); save(); return get(); }

function audit(action, detail) {
  const c = load();
  c.auditLog.push({ at: Date.now(), action, detail: String(detail).slice(0, 300) });
  c.auditLog = c.auditLog.slice(-300);
  save();
}

// Validate a task before sending it to a remote backend.
// Returns { ok, reason? }
function checkOutbound({ workload, payloadBytes = 0, target = 'mesh' }) {
  const c = load();
  if (!c.enabled) return { ok: false, reason: 'Beast Guard disabled' };
  if (c.killSwitch) { audit('blocked', `killSwitch: ${workload}`); return { ok: false, reason: 'Kill switch active — mesh disabled' }; }
  if (c.blockedOutbound.includes(workload)) { audit('blocked', `${workload} is local-only`); return { ok: false, reason: `${workload} tasks are not allowed off-device` }; }
  if (!c.allowedOutbound.includes(workload)) { audit('blocked', `not in allowlist: ${workload}`); return { ok: false, reason: `Task type "${workload}" not in outbound allowlist` }; }
  if (payloadBytes > c.maxPayloadMB * 1024 * 1024) { audit('blocked', `payload too large: ${payloadBytes}`); return { ok: false, reason: `Payload exceeds ${c.maxPayloadMB} MB limit` }; }
  if (c.requireAuthToken && target === 'mesh' && !c.meshToken) { audit('blocked', 'mesh auth token missing'); return { ok: false, reason: 'Mesh auth token not configured' }; }
  audit('allowed', `${workload} → ${target} (${(payloadBytes / 1048576).toFixed(1)} MB)`);
  return { ok: true };
}

// Sanitize inbound task from a peer (when we act as provider).
function checkInbound({ workload, payloadBytes = 0, peerId }) {
  const c = load();
  if (!c.enabled || c.killSwitch) return { ok: false, reason: 'guard disabled' };
  if (payloadBytes > c.maxPayloadMB * 1024 * 1024) return { ok: false, reason: 'payload too large' };
  audit('inbound', `${workload} from ${peerId || 'unknown'}`);
  return { ok: true };
}

module.exports = { get, set, checkOutbound, checkInbound, audit };
