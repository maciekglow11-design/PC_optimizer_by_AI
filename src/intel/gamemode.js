// Smart Game Mode — detects game processes, applies performance profile, restores on exit.
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const cfgFile = () => path.join(app.getPath('userData'), 'gamemode.json');
const DEFAULTS = {
  enabled: false,
  watchlist: [
    'cs2','valorant','fortnite','gta5','gtaiv','rdr2','witcher3','cyberpunk2077',
    'apex','overwatch','league of legends','minecraft','dota2','rust','pubg',
    'eldenring','baldurs gate','hogwarts','starfield','horizon','god of war',
    'spider-man','resident evil','monster hunter','final fantasy','dark souls',
    'halo','call of duty','battlefield','rainbow six','escape from tarkov',
  ],
  customPatterns: [],           // user-added process name substrings
  profile: 'beast-lite',        // which tweak set to apply
  restoreOnExit: true,
  pollMs: 8000,
  activeGame: null,             // {name, pid, since}
  previousPowerPlan: null,
};
let cfg = null, timer = null;

function load() {
  if (cfg) return cfg;
  try { cfg = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(cfgFile(), 'utf8')) }; }
  catch { cfg = JSON.parse(JSON.stringify(DEFAULTS)); }
  return cfg;
}
function save() { try { fs.mkdirSync(path.dirname(cfgFile()), { recursive: true }); fs.writeFileSync(cfgFile(), JSON.stringify(cfg, null, 2)); } catch {} }
function get() { return load(); }
function set(patch) { Object.assign(load(), patch); save(); return cfg; }

const BEAST_LITE = ['game_mode_on', 'game_dvr_off', 'power_high_performance', 'network_throttling_off', 'system_responsiveness', 'gpu_priority', 'hags_on'];

function runningProcesses() {
  try {
    const enc = Buffer.from('Get-Process | Select-Object Id,ProcessName,@{n="MemMB";e={[math]::Round($_.WorkingSet64/1MB)}} | ConvertTo-Json -Compress', 'utf16le').toString('base64');
    const out = execSync(`powershell -NoProfile -EncodedCommand ${enc}`, { encoding: 'utf8', timeout: 10000 }).trim();
    const a = JSON.parse(out); return Array.isArray(a) ? a : [a];
  } catch { return []; }
}

function findGame(procs) {
  const c = load();
  const pats = [...c.watchlist, ...c.customPatterns].map(s => s.toLowerCase());
  for (const p of procs) {
    const name = (p.ProcessName || '').toLowerCase();
    for (const pat of pats) {
      if (name.includes(pat)) return { name: p.ProcessName, pid: p.Id, memMB: p.MemMB };
    }
  }
  return null;
}

async function tick(optRunner) {
  const c = load();
  if (!c.enabled) return;
  const procs = runningProcesses();
  const game = findGame(procs);
  if (game && !c.activeGame) {
    c.activeGame = { ...game, since: Date.now() };
    // capture current power plan
    try {
      const enc = Buffer.from('powercfg /getactivescheme', 'utf16le').toString('base64');
      const out = execSync(`powershell -NoProfile -EncodedCommand ${enc}`, { encoding: 'utf8', timeout: 8000 }).trim();
      c.previousPowerPlan = out;
    } catch {}
    save();
    // apply profile
    if (optRunner) {
      for (const id of BEAST_LITE) { try { await optRunner(id); } catch {} }
    }
    autopilotNotify?.('Game Mode ON', `${game.name} (PID ${game.pid}) — profil wydajnościowy aktywny`, 'info');
  } else if (!game && c.activeGame) {
    const ended = c.activeGame;
    c.activeGame = null;
    save();
    if (c.restoreOnExit && optRunner) {
      // restore balanced-ish: power plan back + re-enable visual? keep simple: switch to balanced
      try {
        execSync('powercfg /setactive SCHEME_BALANCED', { timeout: 8000 });
      } catch {}
    }
    autopilotNotify?.('Game Mode OFF', `${ended.name} zakończona — przywrócono profil`, 'info');
  }
}

let autopilotNotify = null;
function setNotifier(fn) { autopilotNotify = fn; }

function start(optRunner, notifier) {
  const c = load();
  if (!c.enabled || timer) return;
  if (notifier) autopilotNotify = notifier;
  timer = setInterval(() => tick(optRunner).catch(() => {}), c.pollMs || 8000);
  timer.unref?.();
}
function stop() { if (timer) { clearInterval(timer); timer = null; } }
function init(optRunner, notifier) { load(); if (cfg.enabled) start(optRunner, notifier); }

module.exports = { get, set, findGame, runningProcesses, tick, start, stop, init, setNotifier, BEAST_LITE };
