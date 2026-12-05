// Benchmark Lab — repeatable tests: CPU, disk, RAM. Stores history for before/after.
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { app } = require('electron');

function ps(cmd, timeout = 60000) {
  const enc = Buffer.from(cmd, 'utf16le').toString('base64');
  try { return execSync(`powershell -NoProfile -EncodedCommand ${enc}`, { encoding: 'utf8', timeout }).trim(); }
  catch (e) { return ''; }
}

const histFile = () => path.join(app.getPath('userData'), 'benchmarks.json');
function history() { try { return JSON.parse(fs.readFileSync(histFile(), 'utf8')); } catch { return []; } }
function saveHistory(h) { try { fs.writeFileSync(histFile(), JSON.stringify(h.slice(-50))); } catch {} }

/* CPU: tight loop benchmark — iterations/sec proxy */
function benchCpu(iterations = 50000000) {
  const t0 = process.hrtime.bigint();
  let x = 0;
  for (let i = 0; i < iterations; i++) { x += Math.sqrt(i % 1000) * Math.sin(i * 0.001); }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const score = Math.round(iterations / (ms / 1000)); // ops/sec
  return { test: 'cpu', score, unit: 'ops/s', ms: Math.round(ms), detail: `sqrt+sin loop, ${iterations} iter` };
}

/* Disk: sequential write+read of 256MB temp file */
function benchDisk() {
  const tmp = path.join(os.tmpdir(), 'pcopt_bench.bin');
  const sizeMB = 256;
  const buf = Buffer.alloc(1024 * 1024, 0xAB); // 1MB block
  try {
    const t0 = Date.now();
    const fd = fs.openSync(tmp, 'w');
    for (let i = 0; i < sizeMB; i++) fs.writeSync(fd, buf);
    fs.fsyncSync(fd); fs.closeSync(fd);
    const wMs = Date.now() - t0;
    const writeMBs = +(sizeMB / (wMs / 1000)).toFixed(1);

    const t1 = Date.now();
    const fd2 = fs.openSync(tmp, 'r');
    const rb = Buffer.alloc(1024 * 1024);
    let read = 0;
    while (read < sizeMB) { fs.readSync(fd2, rb, 0, rb.length, null); read++; }
    fs.closeSync(fd2);
    const rMs = Date.now() - t1;
    const readMBs = +(sizeMB / (rMs / 1000)).toFixed(1);
    try { fs.unlinkSync(tmp); } catch {}
    return { test: 'disk', writeMBs, readMBs, score: Math.round((writeMBs + readMBs) / 2), unit: 'MB/s avg', detail: `${sizeMB}MB seq write+read` };
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    return { test: 'disk', error: String(e).slice(0, 200) };
  }
}

/* RAM: bandwidth proxy — allocate and touch 512MB */
function benchRam() {
  const mb = 512;
  const arr = new Float64Array(mb * 1024 * 1024 / 8);
  const t0 = process.hrtime.bigint();
  let s = 0;
  for (let i = 0; i < arr.length; i += 1024) { arr[i] = i * 1.0001; s += arr[i]; }
  // second pass read
  for (let i = 0; i < arr.length; i += 1024) s += arr[i];
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const gbps = +((mb * 2) / (ms / 1000) / 1000).toFixed(1); // GB/s touched (write+read)
  return { test: 'ram', score: Math.round(gbps * 10) / 10, unit: 'GB/s touched', ms: Math.round(ms), detail: `${mb}MB Float64Array` };
}

/* Startup time: last boot duration from event log */
function bootTime() {
  const out = ps(`
$e = Get-WinEvent -FilterHashtable @{LogName='Microsoft-Windows-Diagnostics-Performance/Operational'; Id=100} -MaxEvents 1 -ErrorAction SilentlyContinue
if ($e) { $e.TimeCreated.ToString('o') + '|' + ($e.Message -split "\`n" | Select-Object -First 3 -join ' ') } else { '' }`, 20000);
  return out || null;
}

async function runAll(onProgress) {
  const results = [];
  onProgress && onProgress('cpu', 'running');
  results.push(benchCpu());
  onProgress && onProgress('disk', 'running');
  results.push(benchDisk());
  onProgress && onProgress('ram', 'running');
  results.push(benchRam());
  const h = history();
  const entry = { at: Date.now(), results };
  h.push(entry);
  saveHistory(h);
  return { entry, previous: h.length > 1 ? h[h.length - 2] : null, history: h.slice(-10) };
}

function compare() {
  const h = history();
  if (h.length < 2) return { enough: false, message: 'Need at least 2 benchmark runs for comparison' };
  const last = h[h.length - 1], prev = h[h.length - 2];
  const diffs = {};
  for (const r of last.results) {
    const p = prev.results.find(x => x.test === r.test);
    if (p && r.score && p.score) {
      diffs[r.test] = {
        before: p.score, after: r.score,
        deltaPct: +(((r.score - p.score) / p.score) * 100).toFixed(1),
        unit: r.unit,
      };
    }
  }
  return { enough: true, lastAt: last.at, prevAt: prev.at, diffs };
}

module.exports = { runAll, compare, history, benchCpu, benchDisk, benchRam, bootTime };
