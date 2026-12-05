// Disk Intelligence — usage analysis, big files, SSD health, space warnings.
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

function ps(cmd, timeout = 60000) {
  const enc = Buffer.from(cmd, 'utf16le').toString('base64');
  try { return execSync(`powershell -NoProfile -EncodedCommand ${enc}`, { encoding: 'utf8', timeout }).trim(); }
  catch { return ''; }
}

function driveUsage() {
  const out = ps(`
Get-PSDrive -PSProvider FileSystem | Where-Object {$_.Used -ne $null} | Select-Object Name,@{n='UsedGB';e={[math]::Round($_.Used/1GB,1)}},@{n='FreeGB';e={[math]::Round($_.Free/1GB,1)}},@{n='TotalGB';e={[math]::Round(($_.Used+$_.Free)/1GB,1)}},@{n='FreePct';e={[math]::Round($_.Free/($_.Used+$_.Free)*100,1)}} | ConvertTo-Json -Compress`);
  try { const a = JSON.parse(out); return Array.isArray(a) ? a : [a]; } catch { return []; }
}

function bigFolders(root = 'C:\\Users', depth = 2, minMB = 500) {
  // top-level folder sizes under user profile (fast-ish: sums child dirs one level deep)
  const out = ps(`
$results = @()
Get-ChildItem '${root}' -Directory -ErrorAction SilentlyContinue | ForEach-Object {
  $size = (Get-ChildItem $_.FullName -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
  if ($size -gt ${minMB}*1MB) { $results += [pscustomobject]@{path=$_.FullName; sizeGB=[math]::Round($size/1GB,2)} }
}
$results | Sort-Object sizeGB -Descending | Select-Object -First 15 | ConvertTo-Json -Compress`, 120000);
  try { const a = JSON.parse(out); return Array.isArray(a) ? a : (a ? [a] : []); } catch { return []; }
}

function bigFiles(dirs = ['C:\\Users\\' + require('os').userInfo().username + '\\Downloads', 'C:\\Users\\' + require('os').userInfo().username + '\\Desktop', 'C:\\Users\\' + require('os').userInfo().username + '\\Documents'], minMB = 300) {
  const dirList = dirs.map(d => `'${d.replace(/'/g, "''")}'`).join(',');
  const out = ps(`
Get-ChildItem ${dirList} -Recurse -File -ErrorAction SilentlyContinue | Where-Object {$_.Length -gt ${minMB}*1MB} | Sort-Object Length -Descending | Select-Object -First 20 FullName,@{n='SizeMB';e={[math]::Round($_.Length/1MB,1)}},LastWriteTime | ConvertTo-Json -Compress`, 90000);
  try { const a = JSON.parse(out); return Array.isArray(a) ? a : (a ? [a] : []); } catch { return []; }
}

function ssdHealth() {
  const out = ps(`
Get-PhysicalDisk | Select-Object FriendlyName,MediaType,HealthStatus,@{n='SizeGB';e={[math]::Round($_.Size/1GB)}},BusType | ConvertTo-Json -Compress
Get-PhysicalDisk | Get-StorageReliabilityCounter -ErrorAction SilentlyContinue | Select-Object Temperature,Wear,ReadErrorsTotal,WriteErrorsTotal,PowerOnHours | ConvertTo-Json -Compress`, 30000);
  // two JSON docs — parse separately
  const parts = out.split(/\}\s*\[/).join('},{').split('}{');
  // simpler: run two queries
  const disksOut = ps(`Get-PhysicalDisk | Select-Object FriendlyName,MediaType,HealthStatus,@{n='SizeGB';e={[math]::Round($_.Size/1GB)}},BusType | ConvertTo-Json -Compress`, 20000);
  const relOut = ps(`Get-PhysicalDisk | Get-StorageReliabilityCounter -ErrorAction SilentlyContinue | Select-Object DeviceId,Temperature,Wear,PowerOnHours | ConvertTo-Json -Compress`, 25000);
  const parse = (s) => { try { const a = JSON.parse(s); return Array.isArray(a) ? a : (a ? [a] : []); } catch { return []; } };
  return { disks: parse(disksOut), reliability: parse(relOut) };
}

function tempFilesSize() {
  const out = ps(`
$paths = @($env:TEMP, "$env:SystemRoot\\Temp", "$env:LOCALAPPDATA\\Temp")
$total = 0
foreach ($p in $paths) { if (Test-Path $p) { $total += (Get-ChildItem $p -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum } }
[math]::Round($total/1MB,1)`, 60000);
  return parseFloat(out) || 0;
}

function analyze() {
  const drives = driveUsage();
  const health = ssdHealth();
  const tempMB = tempFilesSize();
  const warnings = [];
  for (const d of drives) {
    if (d.FreePct < 10) warnings.push({ level: 'critical', msg: `${d.Name}: only ${d.FreePct}% free (${d.FreeGB}GB) — risk of data loss` });
    else if (d.FreePct < 20) warnings.push({ level: 'warn', msg: `${d.Name}: ${d.FreePct}% free — consider cleanup` });
  }
  for (const dk of health.disks) {
    if (dk.HealthStatus !== 'Healthy') warnings.push({ level: 'critical', msg: `${dk.FriendlyName}: ${dk.HealthStatus}` });
  }
  for (const r of health.reliability) {
    if (r.Wear != null && r.Wear > 80) warnings.push({ level: 'warn', msg: `SSD wear ${r.Wear}% — plan replacement` });
    if (r.Temperature > 70) warnings.push({ level: 'warn', msg: `SSD temp ${r.Temperature}°C` });
  }
  if (tempMB > 2048) warnings.push({ level: 'info', msg: `Temp files: ${tempMB}MB — run disk cleanup` });
  return { drives, health, tempFilesMB: tempMB, warnings, bigFolders: null, bigFiles: null };
}

function fullAnalysis() {
  const base = analyze();
  base.bigFolders = bigFolders();
  base.bigFiles = bigFiles();
  return base;
}

module.exports = { driveUsage, bigFolders, bigFiles, ssdHealth, tempFilesSize, analyze, fullAnalysis };
