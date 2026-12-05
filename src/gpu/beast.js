// Beast Engine facade — combines Mesh + Scheduler + Exchange + Guard.
const mesh = require('./mesh');
const scheduler = require('./scheduler');
const exchange = require('./exchange');
const guard = require('./guard');
const costGuard = require('./costGuard');
const providers = require('./providers');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const instFile = () => path.join(app.getPath('userData'), 'gpu-instances.json');

function localCandidate() {
  const gpu = mesh.gpuInfo;
  return {
    id: 'local', kind: 'local', name: 'This device',
    gpu: gpu.name, vramGB: gpu.vramGB, rttMs: 0, costPerHour: 0,
    tier: scheduler.GPU_TIER(gpu.name), caps: ['cpu', gpu.vramGB > 0 ? 'gpu' : ''].filter(Boolean),
  };
}

function meshCandidates() {
  return mesh.status().peers
    .filter(p => p.caps && (p.caps.ollama || p.caps.render || p.vramGB > 0))
    .map(p => ({
      id: 'mesh:' + p.id, kind: 'peer', name: p.name || p.id,
      gpu: p.gpu, vramGB: p.vramGB || 0, rttMs: p.rtt ?? 20, costPerHour: 0,
      tier: scheduler.GPU_TIER(p.gpu), caps: Object.keys(p.caps || {}).filter(k => p.caps[k]),
      shareEnabled: !!p.caps?.shareEnabled,
    }));
}

function cloudCandidates() {
  let instances = [];
  try { instances = JSON.parse(fs.readFileSync(instFile(), 'utf8')); } catch {}
  return instances.map(i => ({
    id: 'cloud:' + i.id, kind: 'cloud', name: `${i.provider}:${i.name || i.id}`,
    gpu: i.gpuType || i._offer?.gpu_name || 'unknown', vramGB: 0, rttMs: 60, costPerHour: i.costPerHour || 0.72,
    tier: scheduler.GPU_TIER(i.gpuType || ''), status: i.status,
  }));
}

function allCandidates() {
  return [localCandidate(), ...meshCandidates(), ...cloudCandidates()];
}

function status() {
  const m = mesh.status();
  const x = exchange.status();
  const g = guard.get();
  return {
    mesh: {
      machineId: m.machineId, hostname: m.hostname, gpu: m.gpu,
      shareEnabled: m.shareEnabled, apiPort: m.apiPort,
      peers: m.peers, allowlist: m.allowlist,
    },
    exchange: { balance: x.balance, lifetimeEarned: x.lifetimeEarned, lifetimeSpent: x.lifetimeSpent, shareEnabled: x.shareEnabled, ledger: x.ledger, earnRate: x.earnRatePerTierPoint, spendRate: x.spendRatePerTierPoint },
    guard: { enabled: g.enabled, killSwitch: g.killSwitch, allowedOutbound: g.allowedOutbound, blockedOutbound: g.blockedOutbound, maxPayloadMB: g.maxPayloadMB, requireAuthToken: g.requireAuthToken, maxConcurrentRemote: g.maxConcurrentRemote, auditLog: g.auditLog.slice(-30) },
    scheduler: { taskProfiles: Object.keys(scheduler.TASK_PROFILES) },
    candidates: allCandidates(),
  };
}

function scheduleTest({ workload = 'llm', estMinutes = 60 }) {
  const cands = allCandidates();
  const result = scheduler.schedule({ workload, candidates: cands, estMinutes });
  return result;
}

async function pingPeers() { return mesh.pingAll(); }

async function dispatchToPeer(peerId, job) {
  const wl = job.workload || 'batch';
  const check = guard.checkOutbound({ workload: wl, payloadBytes: JSON.stringify(job).length, target: 'mesh' });
  if (!check.ok) throw new Error('Guard: ' + check.reason);
  // credits: estimate cost, spend before dispatch
  const peer = mesh.status().peers.find(p => p.id === peerId);
  if (peer) {
    const mins = job.estimateMinutes || 15;
    const cost = exchange.costEstimate({ gpuName: peer.gpu, minutes: mins });
    const sp = exchange.spend(cost, `task:${wl}`, 'mesh:' + peerId);
    if (!sp.ok) throw new Error(`Insufficient BEAST credits: need ${cost}, have ${sp.balance}`);
  }
  const res = await mesh.dispatchTask(peerId, job);
  scheduler.recordResult({ workload: wl, deviceId: 'mesh:' + peerId, ok: res.status === 200 && res.body?.ok !== false, durationMs: res.durationMs });
  return res;
}

function earnForSharing(minutes) {
  const gpu = mesh.gpuInfo;
  const amount = exchange.earnEstimate({ gpuName: gpu.name, minutes });
  return exchange.earn(amount, `shared ${minutes}min`, 'local:' + mesh.machineId);
}

function init() {
  mesh.init();
}
function shutdown() {
  mesh.shutdown();
}

module.exports = {
  init, shutdown, status, scheduleTest, pingPeers, dispatchToPeer,
  meshSetConfig: (p) => mesh.setConfig(p),
  exchangeSetShare: (on) => exchange.setShare(on),
  exchangeSetRates: (p) => exchange.setRates(p),
  guardSet: (p) => guard.set(p),
  guardCheck: (o) => guard.checkOutbound(o),
  exchangeStatus: () => exchange.status(),
  exchangeLedger: () => exchange.status().ledger,
  schedulerHistory: () => scheduler.getHistory(),
  earnForSharing,
};
