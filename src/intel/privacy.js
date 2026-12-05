// Privacy & Security Center — Defender, firewall, startup anomalies, guard audit.
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

function ps(cmd, timeout = 20000) {
  const enc = Buffer.from(cmd, 'utf16le').toString('base64');
  try { return execSync(`powershell -NoProfile -EncodedCommand ${enc}`, { encoding: 'utf8', timeout }).trim(); }
  catch { return ''; }
}

function defenderStatus() {
  const out = ps(`
Get-MpComputerStatus -ErrorAction SilentlyContinue | Select-Object AMServiceEnabled,AntivirusEnabled,RealTimeProtectionEnabled,AntivirusSignatureLastUpdated,QuickScanAge | ConvertTo-Json -Compress`);
  try { return JSON.parse(out); } catch { return null; }
}

function firewallStatus() {
  const out = ps(`
Get-NetFirewallProfile -ErrorAction SilentlyContinue | Select-Object Name,Enabled | ConvertTo-Json -Compress`);
  try { const a = JSON.parse(out); return Array.isArray(a) ? a : [a]; } catch { return []; }
}

function smartscreenStatus() {
  return ps(`(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer' -Name 'SmartScreenEnabled' -ErrorAction SilentlyContinue).SmartScreenEnabled`, 10000).trim();
}

function suspiciousStartup() {
  // unsigned executables in startup paths
  const out = ps(`
$sus = @()
$paths = @("$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs\\Startup", "$env:ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Startup")
foreach ($p in $paths) {
  Get-ChildItem $p -Recurse -Include *.exe,*.lnk -ErrorAction SilentlyContinue | ForEach-Object {
    $target = $_.FullName
    if ($_.Extension -eq '.lnk') { try { $sh = New-Object -ComObject WScript.Shell; $target = $sh.CreateShortcut($_.FullName).TargetPath } catch {} }
    if ($target -and (Test-Path $target)) {
      $sig = Get-AuthenticodeSignature $target -ErrorAction SilentlyContinue
      if ($sig.Status -ne 'Valid') { $sus += [pscustomobject]@{name=$_.Name; path=$target; status=($sig.Status -join ',')} }
    }
  }
}
Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -ErrorAction SilentlyContinue | Get-Member -MemberType NoteProperty | Where-Object {$_.Name -notmatch '^PS'} | ForEach-Object {
  $n=$_.Name; $v=(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run').$n
  if ($v -match '\\Temp\\|\\AppData\\Local\\Temp\\|\\Users\\Public\\') { $sus += [pscustomobject]@{name=$n; path=$v; status='runs-from-temp'} }
}
$sus | ConvertTo-Json -Compress`, 40000);
  try { const a = JSON.parse(out); return Array.isArray(a) ? a : (a ? [a] : []); } catch { return []; }
}

function securityScore() {
  const d = defenderStatus();
  const fw = firewallStatus();
  const ss = smartscreenStatus();
  const sus = suspiciousStartup();
  let score = 100, issues = [];
  if (!d || !d.AntivirusEnabled) { score -= 30; issues.push({ level: 'critical', msg: 'Windows Defender wyłączony' }); }
  if (d && !d.RealTimeProtectionEnabled) { score -= 25; issues.push({ level: 'high', msg: 'Ochrona w czasie rzeczywistym wyłączona' }); }
  const fwOff = fw.filter(f => !f.Enabled);
  if (fwOff.length) { score -= 15 * fwOff.length; issues.push({ level: 'high', msg: `Zapora wyłączona: ${fwOff.map(f => f.Name).join(', ')}` }); }
  if (ss === '0' || ss === 'Off') { score -= 10; issues.push({ level: 'medium', msg: 'SmartScreen wyłączony' }); }
  if (sus.length) { score -= Math.min(30, sus.length * 10); issues.push({ level: 'high', msg: `${sus.length} podejrzanych wpisów w autostarcie` }); }
  return { score: Math.max(0, score), issues, defender: d, firewall: fw, smartScreen: ss, suspicious: sus };
}

module.exports = { defenderStatus, firewallStatus, smartscreenStatus, suspiciousStartup, securityScore };
