// Beast Exchange — compute-credit economy.
// Users earn BEAST credits by sharing idle GPU/CPU; spend them on borrowed compute.
// Rates are weighted by actual hardware tier, not just hours.

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { GPU_TIER } = require('./scheduler');

const file = () => path.join(app.getPath('userData'), 'beast-credits.json');
let data = null;

const DEFAULTS = {
  balance: 0,
  lifetimeEarned: 0,
  lifetimeSpent: 0,
  shareEnabled: false,
  // credits per hour of sharing, by GPU tier score (0-100)
  earnRatePerTierPoint: 0.5,   // tier 80 GPU → 40 credits/hour shared
  spendRatePerTierPoint: 0.8,  // using tier 80 GPU costs 64 credits/hour (markup over earn)
  ledger: [],                  // {at, type:'earn'|'spend', amount, reason, device}
};

function load() {
  if (data) return data;
  try { data = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(file(), 'utf8')) }; }
  catch { data = JSON.parse(JSON.stringify(DEFAULTS)); }
  return data;
}
function save() { try { fs.mkdirSync(path.dirname(file()), { recursive: true }); fs.writeFileSync(file(), JSON.stringify(data, null, 2)); } catch {} }

function status() {
  const d = load();
  return {
    balance: Math.round(d.balance * 100) / 100,
    lifetimeEarned: Math.round(d.lifetimeEarned * 100) / 100,
    lifetimeSpent: Math.round(d.lifetimeSpent * 100) / 100,
    shareEnabled: d.shareEnabled,
    earnRatePerTierPoint: d.earnRatePerTierPoint,
    spendRatePerTierPoint: d.spendRatePerTierPoint,
    ledger: d.ledger.slice(-100).reverse(),
  };
}

function earn(amount, reason, device = 'local') {
  const d = load();
  d.balance += amount; d.lifetimeEarned += amount;
  d.ledger.push({ at: Date.now(), type: 'earn', amount: +amount.toFixed(2), reason, device });
  save();
  return d.balance;
}

function spend(amount, reason, device = 'remote') {
  const d = load();
  if (d.balance < amount) return { ok: false, balance: d.balance, needed: amount };
  d.balance -= amount; d.lifetimeSpent += amount;
  d.ledger.push({ at: Date.now(), type: 'spend', amount: +amount.toFixed(2), reason, device });
  save();
  return { ok: true, balance: d.balance };
}

function costEstimate({ gpuName, minutes }) {
  const tier = GPU_TIER(gpuName);
  const d = load();
  const credits = (tier / 100) * d.spendRatePerTierPoint * 60 * (minutes / 60); // credits per hour * hours
  return Math.ceil(credits * 100) / 100;
}

function earnEstimate({ gpuName, minutes }) {
  const tier = GPU_TIER(gpuName);
  const d = load();
  const credits = (tier / 100) * d.earnRatePerTierPoint * 60 * (minutes / 60);
  return Math.ceil(credits * 100) / 100;
}

function setShare(enabled) {
  const d = load();
  d.shareEnabled = !!enabled;
  save();
  return d.shareEnabled;
}

function setRates(patch) {
  const d = load();
  if (patch.earnRatePerTierPoint != null) d.earnRatePerTierPoint = patch.earnRatePerTierPoint;
  if (patch.spendRatePerTierPoint != null) d.spendRatePerTierPoint = patch.spendRatePerTierPoint;
  save();
  return status();
}

module.exports = { status, earn, spend, costEstimate, earnEstimate, setShare, setRates, GPU_TIER };
