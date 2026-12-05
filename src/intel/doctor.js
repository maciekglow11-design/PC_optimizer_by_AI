// Hardware Doctor — real diagnostics: components, temps, throttling, bottlenecks.
const { execSync } = require('child_process');

function ps(cmd, timeout = 20000) {
  const enc = Buffer.from(cmd, 'utf16le').toString('base64');
  try {
    return execSync(`powershell -NoProfile -EncodedCommand ${enc}`, { encoding: 'utf8', timeout }).trim();
  } catch (e) { return ''; }
}

function cpuInfo() {
  const out = ps(`
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$load = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average
[pscustomobject]@{
  name=$cpu.Name; cores=$cpu.NumberOfCores; threads=$cpu.NumberOfLogicalProcessors;
  maxClock=$cpu.MaxClockSpeed; loadPct=[math]::Round($load,1);
  l3MB=[math]::Round($cpu.L3CacheSize/1MB,1)
} | ConvertTo-Json -Compress`);
  try { return JSON.parse(out); } catch { return { name: '?', cores: 0, threads: 0, loadPct: 0 }; }
}

function ramInfo() {
  const out = ps(`
$os = Get-CimInstance Win32_OperatingSystem
$total=[math]::Round($os.TotalVisibleMemorySize/1MB,1)
$free=[math]::Round($os.FreePhysicalMemory/1MB,1)
$usedPct=[math]::Round(($total-$free)/$total*100,1)
[pscustomobject]@{totalGB=$total; freeGB=$free; usedPct=$usedPct} | ConvertTo-Json -Compress`);
  try { return JSON.parse(out); } catch { return { totalGB: 0, freeGB: 0, usedPct: 0 }; }
}

function gpuInfo() {
  const out = ps(`Get-CimInstance Win32_VideoController | Select-Object Name,@{n='VRAMGB';e={[math]::Round($_.AdapterRAM/1GB,1)}},DriverVersion,DriverDate | ConvertTo-Json -Compress`);
  try { const a = JSON.parse(out); return Array.isArray(a) ? a : [a]; } catch { return []; }
}

function temps() {
  const out = ps(`
$result = @()
# CPU thermal zones (often unavailable on laptops, try anyway)
try {
  Get-CimInstance -Namespace 'root\\wmi' -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction Stop | ForEach-Object {
    $c = [math]::Round(($_.CurrentTemperature/10)-273.15,1)
    $result += [pscustomobject]@{source='ACPI Thermal'; celsius=$c}
  }
} catch {}
# GPU temp via nvidia-smi if present
try {
  $ns = & nvidia-smi --query-gpu=temperature.gpu,clocks.sm,clocks.max.sm,power.draw,power.limit --format=csv,noheader,nounits 2>$null
  if ($ns) { $p = $ns -split ','; $result += [pscustomobject]@{source='NVIDIA GPU'; celsius=[double]$p[0]; smClock=[double]$p[1]; maxSmClock=[double]$p[2]; powerW=[double]$p[3]; powerLimitW=[double]$p[4]} }
} catch {}
# AMD GPU via WMI (limited)
try {
  Get-CimInstance -Namespace 'root\\cimv2' -ClassName Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -ErrorAction Stop | Out-Null
} catch {}
$result | ConvertTo-Json -Compress`, 15000);
  try { const a = JSON.parse(out); return Array.isArray(a) ? a : (out ? [a] : []); } catch { return out ? [JSON.parse(out)] : []; }
}

function diskHealth() {
  const out = ps(`
Get-PhysicalDisk | Select-Object FriendlyName,MediaType,HealthStatus,OperationalStatus,@{n='SizeGB';e={[math]::Round($_.Size/1GB)}},BusType | ConvertTo-Json -Compress`, 20000);
  try { const a = JSON.parse(out); return Array.isArray(a) ? a : [a]; } catch { return []; }
}

function storageReliability() {
  const out = ps(`
Get-PhysicalDisk | Get-StorageReliabilityCounter -ErrorAction SilentlyContinue | Select-Object DeviceId,Temperature,ReadErrorsTotal,WriteErrorsTotal,PowerOnHours,Wear | ConvertTo-Json -Compress`, 25000);
  try { const a = JSON.parse(out); return Array.isArray(a) ? a : (a ? [a] : []); } catch { return []; }
}

function networkInfo() {
  const out = ps(`
$wifi = netsh wlan show interfaces 2>$null | Select-String 'SSID|Signal|Receive rate|Transmit rate|Channel'
$ip = Get-NetIPAddress -AddressFamily IPv4 | Where-Object {$_.InterfaceAlias -notmatch 'Loopback'} | Select-Object -First 3 InterfaceAlias,IPAddress
[pscustomobject]@{wifi=($wifi -join ' | '); ips=($ip | ForEach-Object {"$($_.InterfaceAlias): $($_.IPAddress)"}) -join '; '} | ConvertTo-Json -Compress`, 15000);
  try { return JSON.parse(out); } catch { return { wifi: '', ips: '' }; }
}

function bottlenecks({ cpu, ram, temps: tp, disks }) {
  const issues = [];
  // RAM pressure
  if (ram.usedPct > 90) issues.push({ level: 'high', area: 'RAM', msg: `RAM ${ram.usedPct}% zajęte — ${(ram.totalGB - ram.freeGB).toFixed(1)}GB używane. Zamknij aplikacje w tle lub dodaj RAM.` });
  else if (ram.usedPct > 80) issues.push({ level: 'medium', area: 'RAM', msg: `RAM ${ram.usedPct}% — blisko limitu. Rozważ wyłączenie aplikacji w tle.` });
  // CPU load sustained
  if (cpu.loadPct > 95) issues.push({ level: 'high', area: 'CPU', msg: `CPU ${cpu.loadPct}% — procesor jest wąskim gardłem. Sprawdź procesy w tle.` });
  else if (cpu.loadPct > 80) issues.push({ level: 'medium', area: 'CPU', msg: `CPU ${cpu.loadPct}% — wysokie obciążenie.` });
  // Temps
  for (const t of (tp || [])) {
    if (t.celsius && t.celsius > 90) issues.push({ level: 'critical', area: 'Thermal', msg: `${t.source}: ${t.celsius}°C — PRZEGRZEWANIE. Throttling pewny. Zatrzymaj obciążenie, wyczyść wentylatory.` });
    else if (t.celsius && t.celsius > 85) issues.push({ level: 'high', area: 'Thermal', msg: `${t.source}: ${t.celsius}°C — gorąco, spodziewaj się throttlingu.` });
    else if (t.celsius && t.celsius > 80) issues.push({ level: 'medium', area: 'Thermal', msg: `${t.source}: ${t.celsius}°C — ciepło.` });
  }
  // GPU thermal via power draw ratio
  for (const t of (tp || [])) {
    if (t.source === 'NVIDIA GPU' && t.powerW && t.powerLimitW && t.powerW / t.powerLimitW > 0.95) {
      issues.push({ level: 'medium', area: 'GPU', msg: `GPU pobiera ${Math.round(t.powerW)}W/${Math.round(t.powerLimitW)}W — blisko limitu mocy.` });
    }
  }
  // Disk health
  for (const d of (disks || [])) {
    if (d.HealthStatus && d.HealthStatus !== 'Healthy') issues.push({ level: 'critical', area: 'Disk', msg: `${d.FriendlyName}: HealthStatus=${d.HealthStatus} — dysk wymaga uwagi.` });
  }
  // iGPU warning
  const igpu = (gpuInfoCached() || []).find(g => /intel|amd.*graphics|radeon.*graphics/i.test(g.Name || '') && !/nvidia|geforce|rtx|quadro/i.test(g.Name || ''));
  if (igpu && igpu.VRAMGB <= 2) issues.push({ level: 'info', area: 'GPU', msg: `iGPU (${igpu.Name}) z ${igpu.VRAMGB}GB — do gier/AI użyj GPU Cloud lub Beast Mesh.` });
  return issues;
}

let _gpuCache = null;
function gpuInfoCached() { if (!_gpuCache) _gpuCache = gpuInfo(); return _gpuCache; }

function fullScan() {
  const cpu = cpuInfo();
  const ram = ramInfo();
  const gpus = gpuInfoCached();
  const tp = temps();
  const disks = diskHealth();
  const reliability = storageReliability();
  const net = networkInfo();
  const issues = bottlenecks({ cpu, ram, temps: tp, disks });
  return {
    timestamp: Date.now(),
    cpu, ram, gpus, temps: tp, disks, reliability, network: net,
    issues,
    score: Math.max(0, 100 - issues.reduce((s, i) => s + ({ critical: 30, high: 15, medium: 7, info: 2 }[i.level] || 0), 0)),
  };
}

function quickVitals() {
  const cpu = cpuInfo();
  const ram = ramInfo();
  return { cpuPct: cpu.loadPct || 0, ramPct: ram.usedPct || 0, ramFreeGB: ram.freeGB || 0, ramTotalGB: ram.totalGB || 0, cpuName: cpu.name, cores: cpu.cores };
}

module.exports = { fullScan, quickVitals, cpuInfo, ramInfo, gpuInfo: gpuInfoCached, temps, diskHealth, networkInfo, bottlenecks };
