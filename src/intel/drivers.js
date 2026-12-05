// Driver Intelligence — detect problem devices, missing drivers, updates info.
const { execSync } = require('child_process');

function ps(cmd, timeout = 30000) {
  const enc = Buffer.from(cmd, 'utf16le').toString('base64');
  try { return execSync(`powershell -NoProfile -EncodedCommand ${enc}`, { encoding: 'utf8', timeout }).trim(); }
  catch { return ''; }
}

function problemDevices() {
  const out = ps(`
Get-PnpDevice -ErrorAction SilentlyContinue | Where-Object {$_.Status -ne 'OK' -and $_.Status -ne 'Unknown'} | Select-Object Status,Class,FriendlyName,InstanceId | ConvertTo-Json -Compress`, 30000);
  try { const a = JSON.parse(out); return Array.isArray(a) ? a : (a ? [a] : []); } catch { return []; }
}

function allDevicesSummary() {
  const out = ps(`
Get-PnpDevice -Class Display,Net,MEDIA,SCSIAdapter -ErrorAction SilentlyContinue | Select-Object Status,Class,FriendlyName | ConvertTo-Json -Compress`, 30000);
  try { const a = JSON.parse(out); return Array.isArray(a) ? a : (a ? [a] : []); } catch { return []; }
}

function driverVersions() {
  const out = ps(`
Get-CimInstance Win32_PnPSignedDriver -ErrorAction SilentlyContinue | Where-Object {$_.DeviceName -match 'NVIDIA|AMD|Intel.*Graphics|Realtek|Intel.*Network|Wireless|Bluetooth'} | Select-Object DeviceName,DriverVersion,DriverDate,Manufacturer | Sort-Object DeviceName | ConvertTo-Json -Compress`, 40000);
  try { const a = JSON.parse(out); return Array.isArray(a) ? a : (a ? [a] : []); } catch { return []; }
}

function windowsUpdateDrivers() {
  // Check pending driver updates via Windows Update COM (may be slow)
  const out = ps(`
try {
  $s = New-Object -ComObject Microsoft.Update.Session
  $sr = $s.CreateUpdateSearcher().Search('IsInstalled=0 and Type=\"Driver\"')
  $sr.Updates | ForEach-Object { $_.Title } | ConvertTo-Json -Compress
} catch { '[]' }`, 120000);
  try { const a = JSON.parse(out); return Array.isArray(a) ? a : []; } catch { return []; }
}

function scan() {
  const problems = problemDevices();
  const drivers = driverVersions();
  const updates = windowsUpdateDrivers();
  return {
    timestamp: Date.now(),
    problemDevices: problems,
    driverCount: drivers.length,
    drivers: drivers.slice(0, 30),
    pendingDriverUpdates: updates,
    recommendations: [
      ...problems.map(p => ({ level: 'high', msg: `${p.FriendlyName}: ${p.Status} — wymaga uwagi` })),
      ...(updates.length ? [{ level: 'info', msg: `${updates.length} aktualizacji sterowników w Windows Update` }] : []),
    ],
  };
}

module.exports = { problemDevices, allDevicesSummary, driverVersions, windowsUpdateDrivers, scan };
