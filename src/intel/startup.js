// Startup Intelligence — list, evaluate, enable/disable autostart entries.
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

function ps(cmd, timeout = 20000) {
  const enc = Buffer.from(cmd, 'utf16le').toString('base64');
  try { return execSync(`powershell -NoProfile -EncodedCommand ${enc}`, { encoding: 'utf8', timeout }).trim(); }
  catch { return ''; }
}

// Known-heavy / commonly-unwanted startup names for impact scoring
const HEAVY = /steam|epic|origin|uplay|battle|riot|spotify|discord|teams|onedrive|dropbox|googledrive|skype|whatsapp|telegram|nvidia.*container|amd.*software|razer|icue|logi|corsair|wallpaper|cloud|sync|updater|helper|tray/i;
const UNWANTED = /coin|miner|crypto.*wallet|bundle|offer|deal|search.*protect|driver.*updater|registry.*clean/i;

function impactOf(name) {
  if (UNWANTED.test(name)) return { score: 90, label: 'Podejrzany' };
  if (HEAVY.test(name)) return { score: 70, label: 'Ciężki' };
  return { score: 30, label: 'Lekki' };
}

function listEntries() {
  const out = ps(`
$entries = @()
# HKCU Run
Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -ErrorAction SilentlyContinue | Get-Member -MemberType NoteProperty | Where-Object {$_.Name -notmatch '^PS'} | ForEach-Object {
  $n=$_.Name; $v=(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run').$n
  $entries += [pscustomobject]@{name=$n; command=($v -replace '"',''); hive='HKCU'; key='Run'}
}
# HKLM Run
Get-ItemProperty 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -ErrorAction SilentlyContinue | Get-Member -MemberType NoteProperty | Where-Object {$_.Name -notmatch '^PS'} | ForEach-Object {
  $n=$_.Name; $v=(Get-ItemProperty 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run').$n
  $entries += [pscustomobject]@{name=$n; command=($v -replace '"',''); hive='HKLM'; key='Run'}
}
# Startup folder
Get-ChildItem "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs\\Startup" -ErrorAction SilentlyContinue | ForEach-Object {
  $entries += [pscustomobject]@{name=$_.BaseName; command=$_.FullName; hive='Folder'; key='UserStartup'}
}
Get-ChildItem "$env:ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Startup" -ErrorAction SilentlyContinue | ForEach-Object {
  $entries += [pscustomobject]@{name=$_.BaseName; command=$_.FullName; hive='Folder'; key='CommonStartup'}
}
# Scheduled logon tasks (top 15)
Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object {$_.Triggers.CimClass.CimClassName -match 'Logon' -and $_.State -eq 'Ready'} | Select-Object -First 15 | ForEach-Object {
  $entries += [pscustomobject]@{name='[Task] '+$_.TaskName; command=$_.TaskPath; hive='Task'; key=$_.TaskName}
}
$entries | ConvertTo-Json -Compress`, 30000);
  try {
    const a = JSON.parse(out);
    const list = Array.isArray(a) ? a : [a];
    return list.filter(e => e && e.name).map(e => ({ ...e, impact: impactOf(e.name) }));
  } catch { return []; }
}

// Backup file for disabled entries
const backupFile = () => path.join(app.getPath('userData'), 'startup-backup.json');
function loadBackup() { try { return JSON.parse(fs.readFileSync(backupFile(), 'utf8')); } catch { return {}; } }
function saveBackup(b) { try { fs.writeFileSync(backupFile(), JSON.stringify(b, null, 2)); } catch {} }

function setEnabled(entry, enabled) {
  const backup = loadBackup();
  const id = `${entry.hive}|${entry.key}|${entry.name}`;
  if (entry.hive === 'HKCU' || entry.hive === 'HKLM') {
    const hive = entry.hive === 'HKCU' ? 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' : 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
    if (enabled) {
      // restore from backup
      if (backup[id]) {
        ps(`Set-ItemProperty '${hive}' -Name '${entry.name.replace(/'/g, "''")}' -Value '${backup[id].command.replace(/'/g, "''")}'`);
        delete backup[id];
      }
    } else {
      // store command then remove
      const cmd = ps(`(Get-ItemProperty '${hive}' -Name '${entry.name.replace(/'/g, "''")}').'${entry.name.replace(/'/g, "''")}'`);
      if (cmd) { backup[id] = { command: cmd, at: Date.now() }; }
      ps(`Remove-ItemProperty '${hive}' -Name '${entry.name.replace(/'/g, "''")}' -ErrorAction SilentlyContinue`);
    }
    saveBackup(backup);
    return { ok: true };
  }
  if (entry.hive === 'Folder') {
    const target = path.join(entry.command);
    const disabledDir = path.join(app.getPath('userData'), 'startup-disabled');
    try {
      fs.mkdirSync(disabledDir, { recursive: true });
      if (enabled) {
        const bak = path.join(disabledDir, entry.name + '.lnk');
        if (fs.existsSync(bak)) { fs.renameSync(bak, target); delete backup[id]; }
      } else {
        if (fs.existsSync(target)) { fs.renameSync(target, path.join(disabledDir, entry.name + '.lnk')); backup[id] = { command: target, at: Date.now() }; }
      }
      saveBackup(backup);
      return { ok: true };
    } catch (e) { return { ok: false, error: String(e) }; }
  }
  if (entry.hive === 'Task') {
    if (enabled) ps(`Enable-ScheduledTask -TaskName '${entry.key.replace(/'/g, "''")}' -ErrorAction SilentlyContinue`);
    else ps(`Disable-ScheduledTask -TaskName '${entry.key.replace(/'/g, "''")}' -ErrorAction SilentlyContinue`);
    return { ok: true };
  }
  return { ok: false, error: 'unknown hive' };
}

function isEnabled(entry) {
  // crude check: for Run keys, presence = enabled; folders: file exists; tasks: query state
  if (entry.hive === 'HKCU' || entry.hive === 'HKLM') {
    const hive = entry.hive === 'HKCU' ? 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' : 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
    const out = ps(`(Get-ItemProperty '${hive}' -Name '${entry.name.replace(/'/g, "''")}' -ErrorAction SilentlyContinue).PSObject.Properties.Name -contains '${entry.name.replace(/'/g, "''")}'`);
    return out.trim() === 'True';
  }
  if (entry.hive === 'Folder') return fs.existsSync(entry.command);
  if (entry.hive === 'Task') {
    const out = ps(`(Get-ScheduledTask -TaskName '${entry.key.replace(/'/g, "''")}' -ErrorAction SilentlyContinue).State`);
    return out.trim() === 'Ready';
  }
  return true;
}

module.exports = { listEntries, setEnabled, isEnabled, impactOf };
