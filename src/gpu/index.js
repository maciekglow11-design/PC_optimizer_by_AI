// GPU Cloud orchestrator: instances, providers, cost guard, proxy, router.
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const costGuard = require('./costGuard');
const providers = require('./providers');
const proxy = require('./ollamaProxy');
const router = require('./router');

const instFile = () => path.join(app.getPath('userData'), 'gpu-instances.json');
const PRESET_IMAGES = {
  ollama: 'ollama/ollama:latest',
  comfyui: 'runpod/comfyui:latest',
  pytorch: 'runpod/pytorch:2.4.0-py3.11-cuda12.4.1-devel-ubuntu22.04',
  blender: 'linuxserver/blender:latest',
};

let instances = [];
let pollTimer = null;
let lastActivity = Date.now();

function load() {
  try { instances = JSON.parse(fs.readFileSync(instFile(), 'utf8')); } catch { instances = []; }
}
function save() { try { fs.mkdirSync(path.dirname(instFile()), { recursive: true }); fs.writeFileSync(instFile(), JSON.stringify(instances, null, 2)); } catch {} }

function status() {
  const cfg = costGuard.get();
  return {
    configured: {
      runpod: !!cfg.providers.runpod.apiKey,
      vast: !!cfg.providers.vast.apiKey,
    },
    proxy: proxy.status(),
    budget: { dailyUSD: cfg.dailyBudgetUSD, spentToday: +costGuard.spentToday().toFixed(3), exceeded: costGuard.budgetExceeded() },
    idleTimeoutMin: cfg.idleTimeoutMin,
    autoDestroy: cfg.autoDestroyOnIdle,
    images: PRESET_IMAGES,
    platform: process.platform,
  };
}

function setConfig(cfg) {
  costGuard.set(cfg);
  if (cfg?.remoteOllamaUrl !== undefined || cfg?.ollamaProxyPort !== undefined) {
    const c = costGuard.get();
    proxy.configure({ port: c.ollamaProxyPort, remoteUrl: c.remoteOllamaUrl });
  }
  return status();
}

function listInstances() {
  return instances.map(i => ({ ...i, elapsedMin: Math.round((Date.now() - (i.lastActiveAt || i.createdAt)) / 60000) }));
}

function billTick(inst) {
  // rough hourly cost estimate; real billing via provider API
  if (!inst.costPerHour) return;
  const hours = (Date.now() - (inst._lastBillAt || inst.createdAt)) / 3600000;
  if (hours > 0.05) {
    const cost = +(hours * inst.costPerHour).toFixed(4);
    costGuard.append({ kind: 'usage', instanceId: inst.id, provider: inst.provider, costUSD: cost, label: inst.name });
    inst._lastBillAt = Date.now();
  }
}

async function rent(opts) {
  const cfg = costGuard.get();
  if (costGuard.budgetExceeded()) throw new Error(`Daily budget ${cfg.dailyBudgetUSD} USD exceeded. Raise limit in Settings.`);
  const provider = opts.provider || 'runpod';
  const p = providers[provider];
  if (!p) throw new Error(`Unknown provider: ${provider}`);
  const apiKey = cfg.providers[provider]?.apiKey;
  if (!apiKey) throw new Error(`API key for ${provider} not configured. Add it in GPU Cloud → API keys.`);

  const image = PRESET_IMAGES[opts.workload] || PRESET_IMAGES[opts.imageKey] || opts.image || PRESET_IMAGES.ollama;
  const name = opts.name || `${opts.workload || 'gpu'}-${Date.now().toString(36)}`;

  let inst;
  if (provider === 'runpod') {
    inst = await p.create(apiKey, { name, image, gpuType: opts.gpuType || 'NVIDIA GeForce RTX 5090', diskGb: opts.diskGb || 50 });
  } else if (provider === 'vast') {
    // Vast requires choosing an offer first
    const offers = await p.searchOffers(apiKey, { gpuName: opts.gpuType || 'RTX 5090', maxPrice: opts.maxPrice || 1.25, diskGb: opts.diskGb || 50 });
    if (!offers.length) throw new Error('No suitable Vast.ai offers found (try raising max price or different GPU).');
    inst = await p.create(apiKey, { offerId: offers[0].id, image, diskGb: opts.diskGb || 50, label: name });
    inst.costPerHour = offers[0].dph_total;
    inst._offer = offers[0];
  }
  inst.name = name;
  inst.workload = opts.workload || 'llm';
  inst.lastActiveAt = Date.now();
  inst._lastBillAt = Date.now();
  instances.push(inst);
  save();
  startPolling();
  costGuard.append({ kind: 'rent', instanceId: inst.id, provider, label: name });
  return inst;
}

async function refreshInstance(inst) {
  const cfg = costGuard.get();
  const apiKey = cfg.providers[inst.provider]?.apiKey;
  if (!apiKey) return;
  try {
    const p = providers[inst.provider];
    if (inst.provider === 'runpod') {
      const pod = await p.status(apiKey, inst.id);
      inst.status = pod?.desiredStatus || inst.status;
      const ports = pod?.runtime?.ports || [];
      const httpPort = ports.find(x => x.type === 'http' && (x.privatePort === 11434 || x.publicPort === 11434));
      const anyHttp = ports.find(x => x.type === 'http' && x.isIpPublic);
      inst.endpoints = ports.map(x => ({ ip: x.ip, privatePort: x.privatePort, publicPort: x.publicPort, type: x.type }));
      if (httpPort || anyHttp) {
        const ep = httpPort || anyHttp;
        inst.remoteUrl = `http://${ep.ip}:${ep.publicPort || ep.privatePort}`;
      }
      if (pod?.costPerHr) inst.costPerHour = pod.costPerHr;
    } else if (inst.provider === 'vast') {
      const v = await p.status(apiKey, inst.id);
      inst.status = v?.actual_status || inst.status;
      if (v?.public_ipaddr && v?.ports) {
        // vast returns ports like {"11434/tcp": [{"HostIp":"1.2.3.4","HostPort":"12345"}]}
        const p11434 = v.ports?.['11434/tcp']?.[0] || Object.values(v.ports || {})[0]?.[0];
        if (p11434) inst.remoteUrl = `http://${p11434.HostIp}:${p11434.HostPort}`;
      }
      if (v?.dph_total) inst.costPerHour = v.dph_total;
    }
  } catch {}
  billTick(inst);
  inst.lastActiveAt = Date.now();
  save();
}

async function destroy(id) {
  const idx = instances.findIndex(i => i.id === id || i._offer?.id === id);
  if (idx < 0) return { ok: false, error: 'instance not found' };
  const inst = instances[idx];
  const cfg = costGuard.get();
  const apiKey = cfg.providers[inst.provider]?.apiKey;
  if (apiKey) {
    try {
      if (inst.provider === 'runpod') await providers.runpod.destroy(apiKey, inst.id);
      else if (inst.provider === 'vast') await providers.vast.destroy(apiKey, inst.id);
    } catch (e) { return { ok: false, error: String(e) }; }
  }
  costGuard.append({ kind: 'destroy', instanceId: inst.id, provider: inst.provider, label: inst.name, costUSD: 0 });
  instances.splice(idx, 1);
  save();
  return { ok: true };
}

function touchActivity() { lastActivity = Date.now(); }

async function poll() {
  for (const inst of instances) await refreshInstance(inst);
  // idle auto-destroy
  const cfg = costGuard.get();
  if (cfg.autoDestroyOnIdle) {
    const idleMs = cfg.idleTimeoutMin * 60000;
    for (const inst of [...instances]) {
      if (Date.now() - lastActivity > idleMs) {
        await destroy(inst.id);
      }
    }
  }
}

function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(poll, 60000);
  pollTimer.unref?.();
}

function proxyControl(action) {
  const cfg = costGuard.get();
  if (action === 'start' || action === 'restart') {
    return proxy.start({ port: cfg.ollamaProxyPort, remoteUrl: cfg.remoteOllamaUrl });
  }
  if (action === 'stop') return proxy.stop();
  if (action === 'status') return proxy.status();
  return proxy.status();
}

async function testEndpoint({ url, kind }) {
  // kind: 'ollama' | 'comfyui' | 'generic'
  try {
    const res = await providers.request('GET', url.replace(/\/$/, '') + (kind === 'ollama' ? '/api/version' : kind === 'comfyui' ? '/system_stats' : '/'), { timeout: 10000 });
    return { ok: res.status >= 200 && res.status < 500, status: res.status, body: (res.text || JSON.stringify(res.json || '')).slice(0, 500) };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

function routerInfo() {
  return {
    workloads: ['llm', 'render3d', 'video', 'game', 'cad', 'browser'],
    localLimits: router.LOCAL_LIMITS,
    note: 'Router rozpoznaje typ zadania po nazwie procesu/ścieżki i wybiera backend: local fallback, remote batch, streaming.',
  };
}

function costLog() { return costGuard.readLog().slice(-200); }

function init() {
  load();
  const cfg = costGuard.get();
  if (cfg.ollamaProxyPort && cfg.remoteOllamaUrl) proxy.configure({ port: cfg.ollamaProxyPort, remoteUrl: cfg.remoteOllamaUrl });
  if (instances.length) startPolling();
}

function shutdown() {
  if (pollTimer) clearInterval(pollTimer);
  proxy.stop();
}

module.exports = {
  init, shutdown, status, setConfig, listInstances, rent, destroy,
  proxyControl, testEndpoint, routerInfo, costLog, touchActivity, poll,
};
