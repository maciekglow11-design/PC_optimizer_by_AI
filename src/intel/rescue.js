// Rescue Center — full backup of optimizer state, system restore point, revert everything.
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const dir = () => app.getPath('userData');
const stateFile = () => path.join(dir(), 'state.json');
const backupDir = () => path.join(dir(), 'rescue-backups');

function ps(cmd, timeout = 30000) {
  const enc = Buffer.from(cmd, 'utf16le').toString('base64');
  try { return execSync(`powershell -NoProfile -EncodedCommand ${enc}`, { encoding: 'utf8', timeout }).trim(); }
  catch (e) { return 'ERR:' + String(e).slice(0, 200); }
}

function appliedTweaks() {
  try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { return {}; }
}

function createBackup(label = 'manual') {
  const bk = path.join(backupDir(), `${Date.now()}-${label}`);
  fs.mkdirSync(bk, { recursive: true });
  const files = ['state.json', 'history.json', 'gpu-config.json', 'beast-credits.json', 'beast-guard.json', 'beast-mesh.json', 'autopilot.json', 'gamemode.json'];
  const saved = [];
  for (const f of files) {
    const src = path.join(dir(), f);
    if (fs.existsSync(src)) { fs.copyFileSync(src, path.join(bk, f)); saved.push(f); }
  }
  // also export registry keys we commonly touch? too broad — rely on revert scripts
  const manifest = { at: Date.now(), label, files: saved, appliedTweaks: appliedTweaks() };
  fs.writeFileSync(path.join(bk, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return { ok: true, path: bk, files: saved };
}

function listBackups() {
  try {
    return fs.readdirSync(backupDir()).map(d => {
      const mf = path.join(backupDir(), d, 'manifest.json');
      try { return { dir: d, ...JSON.parse(fs.readFileSync(mf, 'utf8')) }; }
      catch { return { dir: d, at: parseInt(d.split('-')[0]) || 0 }; }
    }).sort((a, b) => (b.at || 0) - (a.at || 0));
  } catch { return []; }
}

function restoreBackup(dirName) {
  const bk = path.join(backupDir(), dirName);
  if (!fs.existsSync(bk)) return { ok: false, error: 'backup not found' };
  const files = fs.readdirSync(bk).filter(f => f !== 'manifest.json');
  const restored = [];
  for (const f of files) {
    fs.copyFileSync(path.join(bk, f), path.join(dir(), f));
    restored.push(f);
  }
  return { ok: true, restored };
}

function createRestorePoint(description = 'PCOptimizer pre-optimization') {
  // Enable restore points if disabled, then create one. Requires admin + System Protection on C:.
  const r1 = ps(`Enable-ComputerRestore -Drive 'C:\\' -ErrorAction SilentlyContinue; Checkpoint-Computer -Description '${description.replace(/'/g, "''")}' -RestorePointType 'MODIFY_SETTINGS'`, 60000);
  return { ok: !String(r1).startsWith('ERR:'), output: r1.slice(0, 300) };
}

function revertAllTweaks(optimizationsModule) {
  // revert every applied tweak that has a revert script
  const applied = appliedTweaks();
  const results = [];
  for (const id of Object.keys(applied)) {
    const t = optimizationsModule.get(id);
    if (t && t.revert) {
      results.push({ id, ok: true }); // actual revert is async via IPC; mark for UI to execute
    }
  }
  return results;
}

function systemReport() {
  const out = ps(`
$os = Get-CimInstance Win32_OperatingSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$ram = [math]::Round($os.TotalVisibleMemorySize/1MB,1)
$disk = Get-PSDrive C | Select-Object @{n='FreeGB';e={[math]::Round($_.Free/1GB,1)}}
$uptime = (Get-Date) - $os.LastBootUpTime
[pscustomobject]@{
  os=$os.Caption; version=$os.Version; build=$os.BuildNumber;
  cpu=$cpu.Name; ramGB=$ram;
  freeGB=$disk.FreeGB;
  uptimeH=[math]::Round($uptime.TotalHours,1)
} | ConvertTo-Json -Compress`, 20000);
  try { return JSON.parse(out); } catch { return {}; }
}

module.exports = { createBackup, listBackups, restoreBackup, createRestorePoint, revertAllTweaks, systemReport, appliedTweaks };
