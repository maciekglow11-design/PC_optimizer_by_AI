// Beast Scheduler — scores candidate backends for a task and picks the best.
// Candidates: local, LAN mesh peers, rented cloud instances.
// Learns from history: remembers which device performed best per workload.

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const histFile = () => path.join(app.getPath('userData'), 'beast-history.json');
let history = [];
function loadHist() { try { history = JSON.parse(fs.readFileSync(histFile(), 'utf8')); } catch { history = []; } }
function saveHist() { try { fs.writeFileSync(histFile(), JSON.stringify(history.slice(-500))); } catch {} }
loadHist();

const GPU_TIER = (name = '') => {
  const n = name.toLowerCase();
  if (/5090/.test(n)) return 100;
  if (/4090|rtx\s*6000|a6000|l40/.test(n)) return 80;
  if (/3090|3080|4070|4080|a5000/.test(n)) return 65;
  if (/3070|3060|4060|a4000/.test(n)) return 50;
  if (/3050|2060|1070|a2000/.test(n)) return 35;
  if (/integrated|intel|amd.*graphics|radeon.*graphics/.test(n)) return 10;
  return 20;
};

// workload → { minTier, parallelizable, latencySensitive }
const TASK_PROFILES = {
  llm:        { minTier: 40, parallelizable: false, latencySensitive: true,  note: 'Single-stream inference — latency matters' },
  render3d:   { minTier: 50, parallelizable: true,  latencySensitive: false, note: 'Frames/tiles can be split across devices' },
  video:      { minTier: 45, parallelizable: true,  latencySensitive: false, note: 'Chunks encode independently' },
  image_gen:  { minTier: 40, parallelizable: true,  latencySensitive: false, note: 'Independent generations parallelize well' },
  game:       { minTier: 70, parallelizable: false, latencySensitive: true,  note: 'Needs streaming — interactive latency critical' },
  cad:        { minTier: 40, parallelizable: false, latencySensitive: true,  note: 'Interactive — local or low-latency only' },
  batch:      { minTier: 30, parallelizable: true,  latencySensitive: false, note: 'Embarrassingly parallel' },
  office:     { minTier: 0,  parallelizable: false, latencySensitive: true,  note: 'Local CPU is fine' },
};

function scoreCandidate(c) {
  // c: {kind:'local'|'peer'|'cloud', name, gpu, vramGB, rttMs, costPerHour, tier}
  const p = TASK_PROFILES[c.workload] || TASK_PROFILES.office;
  let score = 0;
  score += c.tier * 0.5;                                   // raw power
  score -= (c.rttMs || 0) * 0.15;                          // latency penalty (LAN ~1-5ms, WAN 30-100ms)
  score -= (c.costPerHour || 0) * 25;                      // cost penalty
  if (c.vramGB && c.workload === 'llm') score += Math.min(c.vramGB, 48) * 0.8; // VRAM matters for LLM
  // history bonus
  const wins = history.filter(h => h.workload === c.workload && h.device === c.id && h.ok).length;
  const fails = history.filter(h => h.workload === c.workload && h.device === c.id && !h.ok).length;
  score += wins * 4 - fails * 6;
  return Math.round(score * 10) / 10;
}

function schedule({ workload = 'office', candidates = [], estMinutes = 60, budgetUSD = null }) {
  const p = TASK_PROFILES[workload] || TASK_PROFILES.office;
  const scored = candidates.map(c => ({ ...c, score: scoreCandidate({ ...c, workload }) }))
    .filter(c => {
      if (c.tier < p.minTier && c.kind !== 'local') return false; // too weak for remote offload
      if (budgetUSD !== null && (c.costPerHour || 0) * (estMinutes / 60) > budgetUSD) return false;
      return true;
    })
    .sort((a, b) => b.score - a.score);

  const best = scored[0] || null;
  const alternatives = scored.slice(1, 4);
  const parallel = p.parallelizable && scored.filter(c => c.kind !== 'local').length > 1;

  return {
    workload, profile: p, best, alternatives, parallelPossible: parallel,
    reasoning: explain(best, p),
    candidates: scored,
  };
}

function explain(best, p) {
  if (!best) return 'No suitable backend found — local fallback.';
  const parts = [];
  parts.push(`Best: ${best.name} (${best.kind}) — score ${best.score}`);
  if (best.kind === 'local') parts.push('Running locally — no offload needed.');
  else if (best.rttMs != null) parts.push(`Latency ~${best.rttMs}ms${best.rttMs > 50 ? ' (WAN — consider batch tasks only)' : ' (LAN — good for interactive)'}`);
  if (best.costPerHour) parts.push(`Est. cost $${(best.costPerHour * 0.5).toFixed(2)} for 30min task`);
  parts.push(p.note);
  return parts.join(' · ');
}

function recordResult({ workload, deviceId, ok, durationMs }) {
  history.push({ at: Date.now(), workload, device: deviceId, ok, durationMs });
  saveHist();
}

function getHistory() { return history.slice(-50).reverse(); }

module.exports = { schedule, scoreCandidate, recordResult, getHistory, TASK_PROFILES, GPU_TIER };
