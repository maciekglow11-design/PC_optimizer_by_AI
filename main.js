const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const { spawn } = require('child_process');
const fs = require('fs');

const optimizations = require('./src/optimizations');
const gpu = require('./src/gpu');
const beast = require('./src/gpu/beast');
const doctor = require('./src/intel/doctor');
const bench = require('./src/intel/bench');
const autopilot = require('./src/intel/autopilot');
const gamemode = require('./src/intel/gamemode');
const startupIntel = require('./src/intel/startup');
const diskIntel = require('./src/intel/disk');
const netIntel = require('./src/intel/net');
const driverIntel = require('./src/intel/drivers');
const privacyIntel = require('./src/intel/privacy');
const rescue = require('./src/intel/rescue');

let _isAdmin = null;
const isAdmin = () => {
  if (_isAdmin !== null) return _isAdmin;
  try {
    const { execSync } = require('child_process');
    execSync('net session', { stdio: 'ignore' });
    _isAdmin = true;
  } catch { _isAdmin = false; }
  return _isAdmin;
};

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: '#0f1117',
    title: 'PC Optimizer + Borrowed GPU',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, 'src', 'ui', 'index.html'));
}

app.whenReady().then(() => {
  createWindow();
  gpu.init();
  beast.init();
  autopilot.init();
  gamemode.init((id) => optimizations.run(id, () => {}).done, (t, b, l) => autopilot.notify(t, b, l));
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  gpu.shutdown();
  beast.shutdown();
  autopilot.stop();
  gamemode.stop();
  if (process.platform !== 'darwin') app.quit();
});

/* ---------- System info ---------- */
ipcMain.handle('sys:info', async () => {
  const { execSync } = require('child_process');
  const ps = (cmd) => 'powershell -NoProfile -EncodedCommand ' + Buffer.from(cmd, 'utf16le').toString('base64');
  const run = (cmd) => { try { return execSync(ps(cmd), { encoding: 'utf8', timeout: 15000 }).trim(); } catch { return ''; } };
  const os = run('[System.Environment]::OSVersion.VersionString');
  const cpu = run('(Get-CimInstance Win32_Processor).Name');
  const ramGB = run('[math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory/1GB,1)');
  const gpus = run('Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name');
  const disks = run('Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | ForEach-Object { $_.DeviceID + " " + [math]::Round($_.FreeSpace/1GB,1) + "GB wolne z " + [math]::Round($_.Size/1GB,1) + "GB" }');
  const uptime = run('$t=(Get-Date)-(Get-CimInstance Win32_OperatingSystem).LastBootUpTime; [math]::Floor($t.TotalHours).ToString()+"h "+$t.Minutes.ToString()+"m"');
  const battery = run('(Get-CimInstance Win32_Battery).EstimatedChargeRemaining');
  const batteryStatus = run('(Get-CimInstance Win32_Battery).BatteryStatus');
  return {
    os, cpu, ramGB, gpus: gpus.split('\n').filter(Boolean), disks: disks.split('\n').filter(Boolean),
    uptime, battery: battery ? battery + '%' : null,
    onBattery: batteryStatus === '1',
    isAdmin: isAdmin(),
    platform: process.platform,
  };
});

/* ---------- Processes ---------- */
ipcMain.handle('sys:processes', async () => {
  const ps = '$cores=[Environment]::ProcessorCount; $a=@{}; Get-Process -ErrorAction SilentlyContinue | ForEach-Object { $a[$_.Id]=$_.CPU }; Start-Sleep -Milliseconds 600; Get-Process -ErrorAction SilentlyContinue | Sort-Object WorkingSet64 -Descending | Select-Object -First 30 Id,ProcessName,@{n="MemMB";e={[math]::Round($_.WorkingSet64/1MB)}},@{n="CpuPct";e={ if($a.ContainsKey($_.Id) -and $_.CPU){[math]::Round(($_.CPU-$a[$_.Id])/0.6/$cores*100,1)}else{0} }} | ConvertTo-Json -Compress';
  const enc = Buffer.from(ps, 'utf16le').toString('base64');
  try {
    const { execSync } = require('child_process');
    const out = execSync(`powershell -NoProfile -EncodedCommand ${enc}`, { encoding: 'utf8', timeout: 20000 }).trim();
    const arr = JSON.parse(out);
    return Array.isArray(arr) ? arr : [arr];
  } catch { return []; }
});

ipcMain.handle('sys:killProcess', async (_e, pid) => {
  const enc = Buffer.from(`Stop-Process -Id ${parseInt(pid)} -Force -ErrorAction Stop; 'killed'`, 'utf16le').toString('base64');
  try {
    const { execSync } = require('child_process');
    execSync(`powershell -NoProfile -EncodedCommand ${enc}`, { encoding: 'utf8', timeout: 10000 });
    return { ok: true };
  } catch (e) { return { ok: false, error: String(e).slice(0, 200) }; }
});

ipcMain.handle('sys:setPriority', async (_e, pid, prio) => {
  const allowed = ['Idle', 'BelowNormal', 'Normal', 'AboveNormal', 'High', 'RealTime'];
  if (!allowed.includes(prio)) return { ok: false, error: 'bad priority' };
  const enc = Buffer.from(`(Get-Process -Id ${parseInt(pid)} -ErrorAction Stop).PriorityClass='${prio}'; 'ok'`, 'utf16le').toString('base64');
  try {
    const { execSync } = require('child_process');
    execSync(`powershell -NoProfile -EncodedCommand ${enc}`, { encoding: 'utf8', timeout: 10000 });
    return { ok: true };
  } catch (e) { return { ok: false, error: String(e).slice(0, 200) }; }
});

/* ---------- Optimizations ---------- */
const activeRuns = new Map();

ipcMain.handle('opt:list', () => optimizations.list());
ipcMain.handle('opt:status', (_e, id) => optimizations.getStatus(id));
ipcMain.handle('opt:history', () => optimizations.history());
ipcMain.handle('opt:revert', (_e, id) => optimizations.revert(id));

ipcMain.handle('opt:run', async (e, id) => {
  const def = optimizations.get(id);
  if (!def) return { ok: false, error: 'Nieznana optymalizacja' };
  if (def.requiresAdmin && !isAdmin()) {
    return { ok: false, error: 'Ta optymalizacao wymaga uprawnien administratora. Uruchom aplikacje jako administrator.' };
  }
  const job = optimizations.run(id, (chunk) => {
    if (!e.sender.isDestroyed()) e.sender.send('opt:output', { id, chunk });
  });
  activeRuns.set(id, job);
  try {
    const result = await job.done;
    return { ok: result.code === 0, code: result.code, stderr: result.stderr };
  } finally {
    activeRuns.delete(id);
  }
});

ipcMain.handle('opt:runAll', async (e, ids) => {
  const results = [];
  for (const id of ids) {
    const def = optimizations.get(id);
    if (!def || def.requiresAdmin && !isAdmin()) { results.push({ id, ok: false, error: 'wymaga admina lub nieznana' }); continue; }
    const job = optimizations.run(id, (chunk) => {
      if (!e.sender.isDestroyed()) e.sender.send('opt:output', { id, chunk });
    });
    try {
      const r = await job.done;
      const entry = { id, ok: r.code === 0 };
      if (r.code !== 0) entry.error = (r.stderr || '').slice(0, 300);
      results.push(entry);
    } catch (err) {
      results.push({ id, ok: false, error: String(err) });
    }
  }
  return results;
});

ipcMain.handle('opt:cancel', (_e, id) => {
  const job = activeRuns.get(id);
  if (job) job.cancel();
});

/* ---------- GPU module ---------- */
ipcMain.handle('gpu:status', () => gpu.status());
ipcMain.handle('gpu:config', (_e, cfg) => gpu.setConfig(cfg));
ipcMain.handle('gpu:instances', () => gpu.listInstances());
ipcMain.handle('gpu:rent', async (_e, opts) => gpu.rent(opts));
ipcMain.handle('gpu:destroy', async (_e, id) => gpu.destroy(id));
ipcMain.handle('gpu:proxy', (_e, action) => gpu.proxyControl(action));
ipcMain.handle('gpu:test', async (_e, payload) => gpu.testEndpoint(payload));
ipcMain.handle('gpu:router', () => gpu.routerInfo());
ipcMain.handle('gpu:costlog', () => gpu.costLog());
ipcMain.handle('gpu:openExternal', (_e, url) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); });

/* ---------- Beast Engine ---------- */
ipcMain.handle('beast:status', () => beast.status());
ipcMain.handle('beast:schedule', (_e, opts) => beast.scheduleTest(opts || {}));
ipcMain.handle('beast:pingPeers', async () => beast.pingPeers());
ipcMain.handle('beast:dispatch', async (_e, peerId, job) => beast.dispatchToPeer(peerId, job));
ipcMain.handle('beast:meshConfig', (_e, patch) => beast.meshSetConfig(patch || {}));
ipcMain.handle('beast:share', (_e, on) => beast.exchangeSetShare(!!on));
ipcMain.handle('beast:rates', (_e, patch) => beast.exchangeSetRates(patch || {}));
ipcMain.handle('beast:guard', (_e, patch) => patch ? beast.guardSet(patch) : require('./src/gpu/guard').get());
ipcMain.handle('beast:guardCheck', (_e, opts) => require('./src/gpu/guard').checkOutbound(opts || {}));
ipcMain.handle('beast:earnShare', (_e, minutes) => beast.earnForSharing(minutes || 60));
ipcMain.handle('beast:history', () => beast.schedulerHistory());

/* ---------- Intelligence modules ---------- */
ipcMain.handle('intel:doctor', () => doctor.fullScan());
ipcMain.handle('intel:vitals', () => doctor.quickVitals());
ipcMain.handle('intel:temps', () => doctor.temps());
ipcMain.handle('intel:benchRun', async (e) => {
  const r = await bench.runAll((test, status) => {
    if (!e.sender.isDestroyed()) e.sender.send('intel:benchProgress', { test, status });
  });
  return r;
});
ipcMain.handle('intel:benchCompare', () => bench.compare());
ipcMain.handle('intel:benchHistory', () => bench.history());
ipcMain.handle('intel:bootTime', () => bench.bootTime());

ipcMain.handle('intel:autopilotGet', () => autopilot.get());
ipcMain.handle('intel:autopilotSet', (_e, patch) => autopilot.set(patch || {}));
ipcMain.handle('intel:autopilotScan', () => autopilot.scan());
ipcMain.handle('intel:autopilotAction', (_e, action) => autopilot.executeAction(action));

ipcMain.handle('intel:gameGet', () => gamemode.get());
ipcMain.handle('intel:gameSet', (_e, patch) => gamemode.set(patch || {}));
ipcMain.handle('intel:gameStatus', () => ({ active: gamemode.get().activeGame, enabled: gamemode.get().enabled }));

ipcMain.handle('intel:startupList', () => startupIntel.listEntries());
ipcMain.handle('intel:startupToggle', (_e, entry, enabled) => startupIntel.setEnabled(entry, enabled));
ipcMain.handle('intel:startupEnabled', (_e, entry) => startupIntel.isEnabled(entry));

ipcMain.handle('intel:diskAnalyze', () => diskIntel.analyze());
ipcMain.handle('intel:diskFull', () => diskIntel.fullAnalysis());
ipcMain.handle('intel:diskBigFolders', () => diskIntel.bigFolders());
ipcMain.handle('intel:diskBigFiles', () => diskIntel.bigFiles());

ipcMain.handle('intel:netTest', async () => netIntel.fullTest());
ipcMain.handle('intel:netPing', async (_e, host) => netIntel.ping(host));

ipcMain.handle('intel:driversScan', () => driverIntel.scan());
ipcMain.handle('intel:driversProblems', () => driverIntel.problemDevices());

ipcMain.handle('intel:privacyScore', () => privacyIntel.securityScore());

ipcMain.handle('intel:rescueBackup', (_e, label) => rescue.createBackup(label || 'manual'));
ipcMain.handle('intel:rescueList', () => rescue.listBackups());
ipcMain.handle('intel:rescueRestore', (_e, dir) => rescue.restoreBackup(dir));
ipcMain.handle('intel:rescueRestorePoint', (_e, desc) => rescue.createRestorePoint(desc));
ipcMain.handle('intel:rescueReport', () => rescue.systemReport());
ipcMain.handle('intel:rescueApplied', () => rescue.appliedTweaks());

ipcMain.handle('intel:beastAi', async () => {
  // BEAST AI: one-click analyze → plan
  const scan = doctor.fullScan();
  const ap = await autopilot.scan();
  const priv = privacyIntel.securityScore();
  const plan = [];
  // map findings to concrete actions
  for (const issue of scan.issues) {
    if (issue.area === 'RAM' && issue.level !== 'info') plan.push({ action: 'tweak', id: 'reg_disable_background_apps', reason: issue.msg, impact: 'high' });
    if (issue.area === 'Thermal' && issue.level === 'critical') plan.push({ action: 'tweak', id: 'mode_eco', reason: issue.msg, impact: 'critical' });
    if (issue.area === 'Disk') plan.push({ action: 'tweak', id: 'clean_temp', reason: issue.msg, impact: 'medium' });
  }
  if (priv.score < 70) plan.push({ action: 'info', id: 'privacy', reason: `Security score ${priv.score}/100 — review Privacy Center`, impact: 'medium' });
  if (scan.ram.usedPct > 85) plan.push({ action: 'tweak', id: 'svc_telemetry', reason: `RAM ${scan.ram.usedPct}% — disable telemetry services`, impact: 'medium' });
  if (scan.ram.usedPct > 85) plan.push({ action: 'tweak', id: 'svc_search_indexer', reason: 'Reduce background indexing load', impact: 'low' });
  // dedupe
  const seen = new Set();
  const unique = plan.filter(p => !seen.has(p.id) && seen.add(p.id));
  return { scan, autopilot: ap, privacy: priv, plan: unique, timestamp: Date.now() };
});

/* ---------- Logs ---------- */
ipcMain.handle('log:read', () => {
  const p = path.join(app.getPath('userData'), 'optimize.log');
  try { return fs.readFileSync(p, 'utf8').slice(-50000); } catch { return ''; }
});
