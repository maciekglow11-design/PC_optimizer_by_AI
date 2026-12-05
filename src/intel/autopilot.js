// Performance Autopilot — watches system, proposes/executes safe actions.
// Levels: manual (recommendations only), smart (auto safe actions), advanced (rules).
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const doctor = require('./doctor');

const cfgFile = () => path.join(app.getPath('userData'), 'autopilot.json');
const DEFAULTS = {
  level: 'manual',           // manual | smart | advanced
  enabled: false,
  intervalSec: 60,
  rules: {
    highRam: true,           // RAM > 92% → suggest killing top mem process
    highCpu: true,           // CPU > 95% sustained → notify
    highTemp: true,          // temp > 85°C → warn + suggest Eco mode
    lowDisk: true,           // disk < 10% → warn
    idleCleanup: true,       // daily temp clean when idle
  },
  notifications: [],
  lastScan: null,
  actionsTaken: [],
};
let cfg = null, timer = null, lastCpuHigh = 0, lastRamHigh = 0;

function load() {
  if (cfg) return cfg;
  try { cfg = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(cfgFile(), 'utf8')) }; }
  catch { cfg = JSON.parse(JSON.stringify(DEFAULTS)); }
  cfg.rules = { ...DEFAULTS.rules, ...(cfg.rules || {}) };
  return cfg;
}
function save() { try { fs.mkdirSync(path.dirname(cfgFile()), { recursive: true }); fs.writeFileSync(cfgFile(), JSON.stringify(cfg, null, 2)); } catch {} }
function get() { return load(); }
function set(patch) {
  const c = load();
  if (patch.rules) { c.rules = { ...c.rules, ...patch.rules }; delete patch.rules; }
  Object.assign(c, patch);
  save();
  return c;
}

function notify(title, body, level = 'info') {
  const c = load();
  c.notifications.unshift({ at: Date.now(), title, body, level });
  c.notifications = c.notifications.slice(0, 100);
  save();
}

async function topProcesses() {
  const { execSync } = require('child_process');
  const enc = Buffer.from('Get-Process | Sort WorkingSet64 -Descending | Select-Object -First 5 Name,Id,@{n="MemMB";e={[math]::Round($_.WorkingSet64/1MB)}} | ConvertTo-Json -Compress', 'utf16le').toString('base64');
  try {
    const out = execSync(`powershell -NoProfile -EncodedCommand ${enc}`, { encoding: 'utf8', timeout: 10000 }).trim();
    const a = JSON.parse(out); return Array.isArray(a) ? a : [a];
  } catch { return []; }
}

async function scan() {
  const c = load();
  const v = doctor.quickVitals();
  const recs = [];
  const now = Date.now();

  // RAM pressure
  if (v.ramPct > 92 && c.rules.highRam) {
    const procs = await topProcesses();
    const top = procs[0];
    recs.push({
      id: 'ram_pressure', level: 'high', area: 'RAM',
      title: `RAM ${v.ramPct}% zajęte`,
      detail: `Najwięcej RAM: ${top?.Name} (${top?.MemMB}MB). Dostępne: ${v.ramFreeGB.toFixed(1)}GB.`,
      action: { type: 'kill_process', pid: top?.Id, label: `Zabij ${top?.Name}` },
      autoSafe: false,
    });
    if (now - lastRamHigh > 300000) { notify('Wysokie zużycie RAM', `${v.ramPct}% — ${top?.Name} używa ${top?.MemMB}MB`, 'warn'); lastRamHigh = now; }
  }

  // CPU sustained high
  if (v.cpuPct > 95 && c.rules.highCpu) {
    recs.push({ id: 'cpu_pressure', level: 'high', area: 'CPU', title: `CPU ${v.cpuPct}%`, detail: 'Procesor przeciążony — zamknij niepotrzebne procesy lub włącz Tryb Oszczędny.', action: null, autoSafe: false });
    if (now - lastCpuHigh > 300000) { notify('Przeciążony CPU', `${v.cpuPct}% utilization`, 'warn'); lastCpuHigh = now; }
  }

  // Temps — need full scan occasionally
  if (c.rules.highTemp) {
    try {
      const tp = doctor.temps();
      for (const t of tp) {
        if (t.celsius > 85) {
          recs.push({ id: 'thermal', level: 'critical', area: 'Thermal', title: `Przegrzanie: ${t.source} ${t.celsius}°C`, detail: 'Zalecane: Tryb Oszczędny, czyszczenie wentylatorów, podkładka chłodząca.', action: { type: 'eco_mode', label: 'Włącz Tryb Oszczędny' }, autoSafe: true });
          notify('Przegrzanie!', `${t.source}: ${t.celsius}°C`, 'critical');
        } else if (t.celsius > 80) {
          recs.push({ id: 'thermal_warm', level: 'medium', area: 'Thermal', title: `${t.source}: ${t.celsius}°C`, detail: 'Ciepło — monitoruj.', action: null, autoSafe: false });
        }
      }
    } catch {}
  }

  // Disk space
  if (c.rules.lowDisk) {
    const { execSync } = require('child_process');
    const enc = Buffer.from('Get-PSDrive C | Select-Object @{n="FreeGB";e={[math]::Round($_.Free/1GB,1)}},@{n="UsedPct";e={[math]::Round(100-($_.Free/$_.Used*100),0)}} | ConvertTo-Json -Compress', 'utf16le').toString('base64');
    try {
      const out = execSync(`powershell -NoProfile -EncodedCommand ${enc}`, { encoding: 'utf8', timeout: 8000 }).trim();
      const d = JSON.parse(out);
      const freePct = 100 - d.UsedPct;
      if (freePct < 10) {
        recs.push({ id: 'low_disk', level: 'high', area: 'Disk', title: `Dysk C: ${freePct}% wolnego (${d.FreeGB}GB)`, detail: 'Zagrożenie utratą danych / aktualizacjami. Uruchom Dysk Intelligence lub Storage Sense.', action: { type: 'disk_clean', label: 'Wyczyść dysk' }, autoSafe: true });
        notify('Mało miejsca na dysku', `C: ${freePct}% wolnego`, 'warn');
      }
    } catch {}
  }

  c.lastScan = { at: now, vitals: v, recommendations: recs.length };
  c.actionsTaken = recs.filter(r => r.autoSafe && c.level !== 'manual').map(r => ({ at: now, id: r.id }));
  save();
  return { vitals: v, recommendations: recs, level: c.level, enabled: c.enabled };
}

function executeAction(action) {
  // Called from UI when user clicks action button — returns tweak id to run
  if (!action) return null;
  if (action.type === 'kill_process' && action.pid) return { kind: 'kill_process', pid: action.pid };
  if (action.type === 'eco_mode') return { kind: 'run_tweak', tweakId: 'mode_eco' };
  if (action.type === 'disk_clean') return { kind: 'run_tweak', tweakId: 'clean_temp' };
  return null;
}

function start() {
  const c = load();
  if (!c.enabled || timer) return;
  timer = setInterval(() => { scan().catch(() => {}); }, (c.intervalSec || 60) * 1000);
  timer.unref?.();
}
function stop() { if (timer) { clearInterval(timer); timer = null; } }
function init() { load(); if (cfg.enabled) start(); }

module.exports = { get, set, scan, executeAction, notify, start, stop, init, topProcesses };
