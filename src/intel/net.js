// Network Booster — real diagnostics: ping, jitter, packet loss, DNS, Wi-Fi.
const { execSync } = require('child_process');
const dns = require('dns').promises;

function ps(cmd, timeout = 30000) {
  const enc = Buffer.from(cmd, 'utf16le').toString('base64');
  try { return execSync(`powershell -NoProfile -EncodedCommand ${enc}`, { encoding: 'utf8', timeout }).trim(); }
  catch { return ''; }
}

function ping(host, count = 10) {
  return new Promise((resolve) => {
    const out = ps(`
$results = @()
1..${count} | ForEach-Object {
  $r = Test-Connection -ComputerName '${host}' -Count 1 -ErrorAction SilentlyContinue
  if ($r) { $results += $r.ResponseTime }
}
$results -join ','`, 30000);
    const times = out.split(',').map(Number).filter(n => !isNaN(n));
    if (!times.length) return resolve({ host, error: 'unreachable', sent: count, received: 0 });
    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    const jitter = times.length > 1 ? Math.sqrt(times.reduce((s, t) => s + Math.pow(t - avg, 2), 0) / (times.length - 1)) : 0;
    const loss = Math.round((1 - times.length / count) * 100);
    resolve({
      host, sent: count, received: times.length, lossPct: loss,
      avgMs: +avg.toFixed(1), minMs: Math.min(...times), maxMs: Math.max(...times),
      jitterMs: +jitter.toFixed(1),
      grade: loss > 5 ? 'bad' : jitter > 15 ? 'poor' : avg > 100 ? 'fair' : 'good',
    });
  });
}

async function dnsTest(hostname = 'google.com') {
  const t0 = process.hrtime.bigint();
  try {
    const addrs = await dns.lookup(hostname);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    return { hostname, ok: true, ms: +ms.toFixed(1), address: addrs.address };
  } catch (e) {
    return { hostname, ok: false, error: String(e).slice(0, 100) };
  }
}

async function fullTest() {
  const gateway = ps(`(Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Select-Object -First 1).NextHop`, 10000).trim();
  const results = {};
  results.gateway = gateway ? await ping(gateway, 5) : { error: 'no gateway' };
  results.cloudflare = await ping('1.1.1.1', 10);
  results.google = await ping('8.8.8.8', 10);
  results.dns = await dnsTest('google.com');
  results.dnsCloudflare = await dnsTest('cloudflare.com');

  // Wi-Fi info
  results.wifi = ps(`netsh wlan show interfaces`, 10000);

  // Interface stats
  results.interfaces = ps(`Get-NetAdapter | Where-Object Status -eq 'Up' | Select-Object Name,InterfaceDescription,LinkSpeed | ConvertTo-Json -Compress`, 10000);

  // Verdicts
  const issues = [];
  if (results.cloudflare.grade === 'bad' || results.cloudflare.lossPct > 5) issues.push({ level: 'high', msg: `Packet loss do 1.1.1.1: ${results.cloudflare.lossPct}% — problem z łączem` });
  if (results.cloudflare.jitterMs > 20) issues.push({ level: 'medium', msg: `Wysoki jitter: ${results.cloudflare.jitterMs}ms — grasz mogą lagować` });
  if (results.cloudflare.avgMs > 80) issues.push({ level: 'medium', msg: `Wysokie ping: ${results.cloudflare.avgMs}ms do 1.1.1.1` });
  if (!results.dns.ok) issues.push({ level: 'high', msg: `DNS nie działa: ${results.dns.error}` });
  if (results.dns.ms > 100) issues.push({ level: 'low', msg: `DNS wolny: ${results.dns.ms}ms` });

  return { ...results, issues, timestamp: Date.now() };
}

module.exports = { ping, dnsTest, fullTest };
