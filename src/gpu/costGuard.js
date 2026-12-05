// Cost guardian: daily budget, idle auto-shutdown, spend log.
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const dir = () => app.getPath('userData');
const cfgFile = () => path.join(dir(), 'gpu-config.json');
const logFile = () => path.join(dir(), 'gpu-costs.json');

const DEFAULTS = {
  providers: {
    runpod: { apiKey: '', endpoint: 'https://api.runpod.io/graphql' },
    vast: { apiKey: '', endpoint: 'https://console.vast.ai/api/v0' },
  },
  dailyBudgetUSD: 5,
  idleTimeoutMin: 15,
  autoDestroyOnIdle: true,
  defaultGpuType: 'NVIDIA RTX 5090',
  ollamaProxyPort: 11435,
  remoteOllamaUrl: '', // e.g. http://1.2.3.4:11434
};

let cfg = null;
function load() {
  if (cfg) return cfg;
  try { cfg = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(cfgFile(), 'utf8')) }; }
  catch { cfg = JSON.parse(JSON.stringify(DEFAULTS)); }
  return cfg;
}
function save() { try { fs.mkdirSync(dir(), { recursive: true }); fs.writeFileSync(cfgFile(), JSON.stringify(cfg, null, 2)); } catch {} }
function get() { return load(); }
function set(patch) {
  const c = load();
  // deep-merge providers
  if (patch.providers) {
    for (const k of Object.keys(patch.providers)) c.providers[k] = { ...(c.providers[k] || {}), ...patch.providers[k] };
    delete patch.providers;
  }
  Object.assign(c, patch);
  save();
  return c;
}

/* ---- cost log ---- */
function readLog() { try { return JSON.parse(fs.readFileSync(logFile(), 'utf8')); } catch { return []; } }
function append(entry) {
  const log = readLog();
  log.push({ at: new Date().toISOString(), ...entry });
  try { fs.mkdirSync(dir(), { recursive: true }); fs.writeFileSync(logFile(), JSON.stringify(log.slice(-1000), null, 2)); } catch {}
}
function spentToday() {
  const today = new Date().toISOString().slice(0, 10);
  return readLog()
    .filter(e => e.at.slice(0, 10) === today && e.costUSD)
    .reduce((s, e) => s + e.costUSD, 0);
}
function budgetExceeded() {
  const c = load();
  return c.dailyBudgetUSD > 0 && spentToday() >= c.dailyBudgetUSD;
}

module.exports = { get, set, append, readLog, spentToday, budgetExceeded, DEFAULTS };
