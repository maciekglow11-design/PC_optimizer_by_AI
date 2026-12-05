// UI logic — i18n aware
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ---------- toasts ---------- */
function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 350); }, 4200);
}

/* ---------- console output router ---------- */
function consoleFor(tab) {
  return tab === 'turbo' ? $('#turboLog') : $('#optLog');
}
function logTo(tab, s) {
  const el = consoleFor(tab) || $('#optLog');
  el.textContent += s + '\n';
  el.scrollTop = el.scrollHeight;
}
let activeTab = 'dashboard';

/* ---------- tabs ---------- */
$$('.nav-btn').forEach(b => b.addEventListener('click', () => {
  $$('.nav-btn').forEach(x => x.classList.remove('active'));
  $$('.tab').forEach(x => x.classList.remove('active'));
  b.classList.add('active');
  activeTab = b.dataset.tab;
  $('#tab-' + activeTab).classList.add('active');
  if (activeTab === 'log') refreshLog();
  if (activeTab === 'gpu') refreshGpu();
  if (activeTab === 'emu') refreshEmu();
  if (activeTab === 'turbo') refreshProcs();
  if (activeTab === 'beast') refreshBeast();
  if (activeTab === 'doctor') refreshDoctor();
  if (activeTab === 'intel') refreshIntel();
  if (activeTab === 'tools') refreshTools();
  if (activeTab === 'dashboard') refreshDash();
}));

$('#langToggle').addEventListener('click', () => setLang(getLang() === 'pl' ? 'en' : 'pl'));

// re-render dynamic content on language change
window.__i18nRefresh = () => {
  refreshDash(); refreshOpt(); refreshGpu(); refreshEmu(); refreshProcs(); refreshBeast();
  refreshDoctor(); refreshIntel(); refreshTools();
};

/* ---------- dashboard ---------- */
async function refreshDash() {
  const info = await window.api.sysInfo();
  const badge = $('#adminBadge');
  badge.textContent = info.isAdmin ? t('adminOk') : t('adminNo');
  badge.classList.toggle('admin', info.isAdmin);

  $('#sysCards').innerHTML = [
    [t('sysSystem'), info.os], [t('sysCpu'), info.cpu], [t('sysRam'), info.ramGB + ' GB'],
    [t('sysDisks'), (info.disks || []).join(' · ') || '—'], [t('sysUptime'), info.uptime || '—'],
    [t('sysBattery'), info.battery ? info.battery + (info.onBattery ? ' (battery)' : '') : '—'],
    [t('sysGpu'), (info.gpus || []).join(' / ') || '—'],
  ].map(([l, v]) => `<div class="card"><div class="label">${l}</div><div class="value">${esc(v)}</div></div>`).join('');

  // live vitals (CPU/RAM right now)
  try {
    const v = await window.api.intelVitals();
    if (v && v.cpuPct != null) {
      $('#sysCards').innerHTML += `<div class="card"><div class="label">CPU live</div><div class="value">${v.cpuPct}%</div></div>
        <div class="card"><div class="label">RAM live</div><div class="value">${v.ramPct}% (${v.ramFreeGB?.toFixed(1)}GB free)</div></div>`;
    }
  } catch {}

  const st = await window.api.gpuStatus();
  const inst = await window.api.gpuInstances();
  $('#gpuSummary').innerHTML = [
    [t('gEmulator'), st.proxy.running ? `:${st.proxy.port}` : '—'],
    [t('gRemote'), st.proxy.remoteUrl || '—'],
    [t('gInstances'), String(inst.length)],
    [t('gSpend'), `$${st.budget.spentToday.toFixed(3)} / $${st.budget.dailyUSD}`],
  ].map(([l, v]) => `<div class="card"><div class="label">${l}</div><div class="value">${esc(v)}</div></div>`).join('');

  const recos = [
    { t: t('rec1t'), d: t('rec1d') }, { t: t('rec2t'), d: t('rec2d') }, { t: t('rec3t'), d: t('rec3d') },
    { t: t('rec4t'), d: t('rec4d') }, { t: t('rec5t'), d: t('rec5d') },
  ];
  $('#recoList').innerHTML = recos.map(r => `<div class="reco-item"><div class="rtitle">${r.t}</div><div class="rdesc">${r.d}</div></div>`).join('');
}

/* ---------- TURBO ---------- */
const BEAST_IDS = [
  'clean_temp', 'power_high_performance', 'power_processor_boost', 'power_usb_suspend_off',
  'game_mode_on', 'game_dvr_off', 'hags_on', 'network_throttling_off',
  'system_responsiveness', 'gpu_priority', 'reg_visual_performance',
  'reg_menu_delay', 'reg_mouse_hover', 'reg_disable_lastaccess',
  'reg_disable_superfetch', 'reg_priority', 'svc_search_indexer',
];

$('#btnBeast').addEventListener('click', async () => {
  const btn = $('#btnBeast');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>' + t('turboBeastRunning');
  logTo('turbo', '>>> BEAST MODE (' + BEAST_IDS.length + ' tweaks)');
  const results = await window.api.optRunAll(BEAST_IDS);
  const ok = results.filter(r => r.ok).length;
  logTo('turbo', `<<< BEAST done: ${ok}/${results.length} OK`);
  toast(t('turboBeastDone') + ` (${ok}/${results.length})`, ok === results.length ? 'ok' : 'err');
  btn.disabled = false;
  btn.textContent = '🐺 ' + (getLang() === 'pl' ? 'Aktywuj Tryb Bestia' : 'Activate Beast Mode');
  refreshOpt();
});

$('#btnEco').addEventListener('click', async () => {
  const btn = $('#btnEco');
  btn.disabled = true;
  logTo('turbo', '>>> ECO MODE');
  const res = await window.api.optRun('mode_eco');
  logTo('turbo', `<<< ECO code=${res.code ?? '?'} ${res.ok ? 'OK' : 'BŁĄD'}`);
  toast(t('turboEcoDone'), res.ok ? 'ok' : 'err');
  btn.disabled = false;
  refreshOpt();
});

/* ---------- process manager ---------- */
async function refreshProcs() {
  if (activeTab !== 'turbo') return;
  const procs = await window.api.sysProcesses();
  if (!procs.length) { $('#procTable').innerHTML = '<p class="hint" style="padding:14px">—</p>'; return; }
  $('#procTable').innerHTML = `<table><thead><tr>
    <th>${t('turboColProc')}</th><th>${t('turboColPid')}</th><th>${t('turboColCpu')}</th><th>${t('turboColMem')}</th><th>${t('turboColAct')}</th>
  </tr></thead><tbody>` +
    procs.map(p => `<tr>
      <td><b>${esc(p.ProcessName)}</b></td><td>${p.Id}</td><td>${p.CpuPct ?? 0}%</td><td>${p.MemMB}</td>
      <td style="white-space:nowrap">
        <button class="btn" style="padding:4px 9px;font-size:11px" onclick="killProc(${p.Id},'${esc(p.ProcessName)}')">${t('turboKill')}</button>
        <button class="btn" style="padding:4px 9px;font-size:11px" onclick="prioProc(${p.Id},'High')">▲</button>
        <button class="btn" style="padding:4px 9px;font-size:11px" onclick="prioProc(${p.Id},'Normal')">▼</button>
      </td>
    </tr>`).join('') + '</tbody></table>';
}
window.killProc = async (pid, name) => {
  if (!confirm(`${t('turboKill')} ${name} (PID ${pid})?`)) return;
  const r = await window.api.sysKillProcess(pid);
  toast(r.ok ? `${name}: OK` : `${name}: ${r.error || 'błąd'}`, r.ok ? 'ok' : 'err');
  refreshProcs();
};
window.prioProc = async (pid, prio) => {
  const r = await window.api.sysSetPriority(pid, prio);
  toast(r.ok ? `PID ${pid}: ${prio}` : `Błąd: ${r.error || ''}`, r.ok ? 'ok' : 'err');
};
$('#btnRefreshProcs').addEventListener('click', refreshProcs);

/* ---------- optimizations ---------- */
let optData = [];
const runningTweak = new Set();

async function refreshOpt() {
  optData = await window.api.optList();
  renderOpt(optData);
}

function renderOpt(items) {
  const cats = {};
  items.forEach(t => { (cats[t.category] = cats[t.category] || []).push(t); });
  $('#optCategories').innerHTML = Object.entries(cats).map(([cat, list]) => `
    <div class="opt-category"><h3>${catName(cat)}</h3>
      ${list.map(tw => `
        <div class="opt-item ${runningTweak.has(tw.id) ? 'running' : ''}" data-id="${tw.id}">
          <div class="info">
            <div class="name">${runningTweak.has(tw.id) ? '<span class="spinner"></span>' : ''}${optName(tw.id, tw.name)}</div>
            <div class="desc">${optDesc(tw.id, tw.desc)}</div>
          </div>
          <span class="badge ${tw.risk}">${tw.risk === 'info' ? t('optInfo') : t('optRisk') + tw.risk}</span>
          ${tw.requiresAdmin ? `<span class="badge admin">${t('optAdmin')}</span>` : ''}
          <span class="badge ${tw.applied ? 'applied' : 'pending'}">${tw.applied ? t('optApplied') : t('optDefault')}</span>
          ${tw.hasRevert ? `<button class="btn" onclick="revertOpt('${tw.id}')" ${runningTweak.has(tw.id) ? 'disabled' : ''}>${t('optRevert')}</button>` : ''}
          <button class="btn primary" onclick="runOpt('${tw.id}')" ${runningTweak.has(tw.id) ? 'disabled' : ''}>${runningTweak.has(tw.id) ? t('optWorking') : t('optRun')}</button>
        </div>`).join('')}
    </div>`).join('') || `<p class="hint">${t('optNoResults')}</p>`;
}

$('#optSearch').addEventListener('input', (e) => {
  const q = e.target.value.trim().toLowerCase();
  if (!q) return renderOpt(optData);
  renderOpt(optData.filter(tw => (optName(tw.id, tw.name) + ' ' + optDesc(tw.id, tw.desc) + ' ' + catName(tw.category)).toLowerCase().includes(q)));
});

window.runOpt = async (id) => {
  runningTweak.add(id);
  document.querySelector(`.opt-item[data-id="${id}"]`)?.classList.add('running');
  logTo('opt', `>>> ${id}`);
  try {
    const res = await window.api.optRun(id);
    logTo('opt', `<<< ${id} code=${res.code ?? '?'} ${res.ok ? 'OK' : 'BŁĄD: ' + (res.error || res.stderr || '').slice(0, 300)}`);
    if (res.ok) toast(`${optName(id, id)}: ${getLang() === 'pl' ? 'zastosowano' : 'applied'}`, 'ok');
    else toast(`${id}: ${String(res.error || res.stderr || 'code ' + res.code).slice(0, 120)}`, 'err');
  } catch (e) {
    logTo('opt', `<<< ${id} EXCEPTION ${e}`);
    toast(`${id}: exception`, 'err');
  } finally {
    runningTweak.delete(id);
    refreshOpt();
  }
};

window.revertOpt = async (id) => {
  logTo('opt', `>>> revert ${id}`);
  const res = await window.api.optRevert(id);
  logTo('opt', `<<< revert ${id} ${res.ok ? 'OK' : 'BŁĄD: ' + (res.stderr || '').slice(0, 200)}`);
  toast(res.ok ? `${id}: ${getLang() === 'pl' ? 'cofnięto' : 'reverted'}` : `${id}: ${t('optRevertFail')}`, res.ok ? 'ok' : 'err');
  refreshOpt();
};

window.api.onOptOutput(({ id, chunk }) => logTo(activeTab === 'turbo' ? 'turbo' : 'opt', chunk));

$('#btnSafeAll').addEventListener('click', async () => {
  const safe = optData.filter(tw => ['low', 'medium'].includes(tw.risk)).map(tw => tw.id);
  if (!safe.length) return;
  logTo('opt', `>>> SAFE SET (${safe.length})`);
  const btn = $('#btnSafeAll');
  btn.disabled = true;
  const results = await window.api.optRunAll(safe);
  const ok = results.filter(r => r.ok).length;
  logTo('opt', `<<< SAFE SET done: ${ok}/${results.length} OK`);
  toast(`${ok}/${results.length} OK`, ok === results.length ? 'ok' : 'err');
  btn.disabled = false;
  refreshOpt();
});
$('#btnRefreshOpt').addEventListener('click', refreshOpt);

/* ---------- GPU cloud ---------- */
async function refreshGpu() {
  const st = await window.api.gpuStatus();
  const inst = await window.api.gpuInstances();
  const costs = await window.api.gpuCostLog();
  renderInstances(inst);
  renderCosts(costs);
  const s = st.budget;
  $('#costSummary').innerHTML = `<div class="big">$${s.spentToday.toFixed(3)}</div><div style="color:var(--muted)">${t('gpuOfLimit')} $${s.dailyUSD}/day ${s.exceeded ? '— <b style="color:var(--red)">' + t('gpuExceeded') + '</b>' : ''}</div>`;
  if (document.activeElement !== $('#cfgBudget')) $('#cfgBudget').value = s.dailyUSD;
  if (document.activeElement !== $('#cfgIdle')) $('#cfgIdle').value = st.idleTimeoutMin;
  $('#cfgAutoDestroy').checked = st.autoDestroy;
}

function renderInstances(list) {
  if (!list.length) {
    $('#instances').innerHTML = `<p class="hint" style="padding:16px">${t('gpuNoInst')}</p>`;
    return;
  }
  $('#instances').innerHTML = `<table><thead><tr>
    <th>${t('gpuColName')}</th><th>${t('gpuColProvider')}</th><th>${t('gpuColStatus')}</th><th>${t('gpuColGpu')}</th>
    <th>${t('gpuColUrl')}</th><th>${t('gpuColCost')}</th><th>${t('gpuColUptime')}</th><th></th>
  </tr></thead><tbody>` +
    list.map(i => `<tr>
      <td><b>${esc(i.name || i.id)}</b></td><td>${i.provider}</td>
      <td><code>${esc(i.status || '—')}</code></td>
      <td>${esc(i.gpuType || i._offer?.gpu_name || '—')}</td>
      <td><code>${esc(i.remoteUrl || '…')}</code></td>
      <td>${i.costPerHour ? '$' + i.costPerHour : '—'}</td>
      <td>${i.elapsedMin} min</td>
      <td>${i.remoteUrl ? `<a href="#" class="link" onclick="useAsRemote('${esc(i.remoteUrl)}');return false" title="Ustaw jako remote dla Emulatora GPU">⤵ remote</a> ` : ''}<button class="btn danger" onclick="destroyInst('${i.id}')">${t('gpuDestroy')}</button></td>
    </tr>`).join('') + '</tbody></table>';
}
window.useAsRemote = async (url) => {
  await window.api.gpuConfig({ remoteOllamaUrl: url });
  await window.api.gpuProxy('restart');
  toast('Remote ustawiony: ' + url + ' — emulator restartowany', 'ok');
  document.querySelector('.tab[data-tab="emu"]')?.click();
};
window.destroyInst = async (id) => {
  if (!confirm(t('gpuDestroyConfirm'))) return;
  const res = await window.api.gpuDestroy(id);
  toast(res.ok ? t('gpuDestroyed') : t('gpuDestroyFail') + (res.error || ''), res.ok ? 'ok' : 'err');
  refreshGpu();
};

function renderCosts(log) {
  if (!log.length) {
    $('#costLog').innerHTML = `<p class="hint" style="padding:16px">${t('gpuNoCosts')}</p>`;
    return;
  }
  $('#costLog').innerHTML = `<table><thead><tr>
    <th>${t('gpuColTime')}</th><th>${t('gpuColType')}</th><th>${t('gpuColInst')}</th><th>${t('gpuColCost2')}</th>
  </tr></thead><tbody>` +
    log.slice().reverse().map(e => `<tr>
      <td>${new Date(e.at).toLocaleString()}</td><td>${e.kind}</td>
      <td>${esc(e.label || e.instanceId || '')}</td>
      <td>${e.costUSD ? '$' + e.costUSD.toFixed(4) : '—'}</td>
    </tr>`).join('') + '</tbody></table>';
}

$('#btnSaveKeys').addEventListener('click', async () => {
  await window.api.gpuConfig({ providers: {
    runpod: { apiKey: $('#rkRunpod').value.trim() },
    vast: { apiKey: $('#rkVast').value.trim() },
  }});
  $('#rkRunpod').value = ''; $('#rkVast').value = '';
  toast(t('gpuKeysSaved'), 'ok');
});

$('#btnRent').addEventListener('click', async () => {
  const btn = $('#btnRent');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>' + t('gpuRenting');
  try {
    const inst = await window.api.gpuRent({
      provider: $('#rentProvider').value,
      workload: $('#rentWorkload').value,
      gpuType: $('#rentGpu').value.trim(),
      diskGb: parseInt($('#rentDisk').value) || 50,
    });
    toast(`${inst.id}: ${t('gpuRentOk')}`, 'ok');
  } catch (e) {
    toast(t('gpuRentFail') + e.message, 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = '🚀 ' + (getLang() === 'pl' ? 'Wynajmij GPU' : 'Rent GPU');
    refreshGpu();
  }
});

$('#btnSaveCost').addEventListener('click', async () => {
  await window.api.gpuConfig({
    dailyBudgetUSD: parseFloat($('#cfgBudget').value) || 5,
    idleTimeoutMin: parseInt($('#cfgIdle').value) || 15,
    autoDestroyOnIdle: $('#cfgAutoDestroy').checked,
  });
  toast(t('gpuCostSaved'), 'ok');
  refreshGpu();
});

/* ---------- emulator ---------- */
async function refreshEmu() {
  const st = await window.api.gpuStatus();
  const p = st.proxy;
  if (document.activeElement !== $('#emuPort')) $('#emuPort').value = p.port || 11435;
  if (document.activeElement !== $('#emuRemote')) $('#emuRemote').value = p.remoteUrl || '';
  $('#emuPortEcho').textContent = p.port || 11435;
  $('#emuStatus').textContent = p.running
    ? `● RUNNING\n${t('emuLocal')} http://127.0.0.1:${p.port}\n${t('emuRemoteLbl')} ${p.remoteUrl || t('emuNoRemote')}`
    : t('emuStopped');
  const ri = await window.api.gpuRouter();
  $('#routerInfo').innerHTML = ri.workloads.map(w =>
    `<div class="reco-item"><div class="rtitle">${workloadName(w)}</div></div>`).join('') +
    `<p class="hint" style="margin-top:10px">${ri.note}</p>`;
}

$('#btnEmuStart').addEventListener('click', async () => {
  await window.api.gpuConfig({
    ollamaProxyPort: parseInt($('#emuPort').value) || 11435,
    remoteOllamaUrl: $('#emuRemote').value.trim(),
  });
  const res = await window.api.gpuProxy('restart');
  toast(res.running ? `${t('emuProxyUp')} :${res.port}` : t('emuProxyFail'), res.running ? 'ok' : 'err');
  refreshEmu();
});
$('#btnEmuStop').addEventListener('click', async () => { await window.api.gpuProxy('stop'); refreshEmu(); });
$('#btnEmuTest').addEventListener('click', async () => {
  const url = $('#emuRemote').value.trim();
  if (!url) { toast(t('emuEnterUrl'), 'err'); return; }
  const res = await window.api.gpuTest({ url, kind: 'ollama' });
  toast(res.ok ? `${t('emuTestOk')} (${res.status}): ${res.body.slice(0, 80)}` : `${t('emuTestFail')}${res.error || res.body}`, res.ok ? 'ok' : 'err');
});

/* ---------- BEAST ENGINE ---------- */
async function refreshBeast() {
  const st = await window.api.beastStatus();
  if (!st) return;
  // cards
  $('#beastCards').innerHTML = [
    [t('beastGpu'), st.mesh.gpu.name],
    [t('beastVram'), st.mesh.gpu.vramGB + ' GB'],
    [t('beastPeers'), String(st.mesh.peers.length)],
    [t('beastBalance'), st.exchange.balance + ' cr'],
  ].map(([l, v]) => `<div class="card"><div class="label">${l}</div><div class="value">${esc(v)}</div></div>`).join('');
  // token / port / share
  $('#beastToken').value = st.mesh.token || '';
  $('#beastApiPort').value = st.mesh.apiPort;
  $('#chkShare').checked = !!st.mesh.shareEnabled;
  // exchange
  $('#beastBalance').textContent = st.exchange.balance;
  $('#beastEarned').textContent = st.exchange.lifetimeEarned;
  $('#beastSpent').textContent = st.exchange.lifetimeSpent;
  if (document.activeElement !== $('#rateEarn')) $('#rateEarn').value = st.exchange.earnRate ?? 0.5;
  if (document.activeElement !== $('#rateSpend')) $('#rateSpend').value = st.exchange.spendRate ?? 0.8;
  // peers
  const peers = st.mesh.peers || [];
  $('#peerList').innerHTML = peers.length ? peers.map(p => `
    <div class="reco-item">
      <div class="rtitle">${esc(p.name || p.id)} <span class="badge info">${esc(p.gpu || '?')}</span></div>
      <div class="rdesc">${p.ip} · ${p.vramGB || 0}GB VRAM · ${p.rtt != null ? p.rtt + 'ms' : '—'} · caps: ${Object.keys(p.caps || {}).filter(k => p.caps[k]).join(', ') || '—'}</div>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn" style="padding:4px 10px;font-size:11px" onclick="beastPing('${p.id}')">Ping</button>
        <button class="btn" style="padding:4px 10px;font-size:11px" onclick="beastTask('${p.id}','echo')">echo</button>
        <button class="btn" style="padding:4px 10px;font-size:11px" onclick="beastTask('${p.id}','hostinfo')">hostinfo</button>
      </div>
      <div class="status-box" id="peerOut-${p.id}" style="margin-top:8px;display:none"></div>
    </div>`).join('') : `<p class="hint">${t('beastNoPeers')}</p>`;
  // ledger
  renderLedger(st);
  // guard form
  const g = st.guard || {};
  $('#gEnabled').checked = g.enabled !== false;
  $('#gKill').checked = !!g.killSwitch;
  $('#gAuth').checked = g.requireAuthToken !== false;
  $('#gMaxPayload').value = g.maxPayloadMB ?? 2048;
  $('#gMaxRemote').value = g.maxConcurrentRemote ?? 3;
  $('#gAllowed').value = (g.allowedOutbound || []).join(',');
  $('#gBlocked').value = (g.blockedOutbound || []).join(',');
  $('#guardAudit').textContent = (g.auditLog || []).slice().reverse().map(a =>
    `[${new Date(a.at).toLocaleTimeString()}] ${a.action}: ${a.detail}`).join('\n') || '—';
}

function renderLedger(st) {
  // exchange ledger is inside beast:status? we stored ledger in exchange.status — fetch via beastStatus exchange? not included; use dedicated render from status().exchange? ledger not in status(). Simplify: fetch full exchange via beastStatus? Add ledger to status exchange — it has only balance fields. I'll render from st.exchange.ledger if present.
  const ledger = (st.exchange && st.exchange.ledger) || [];
  $('#beastLedger').innerHTML = ledger.length ? `<table><tbody>` +
    ledger.slice(0, 30).map(e => `<tr>
      <td>${new Date(e.at).toLocaleString()}</td>
      <td style="color:${e.type === 'earn' ? 'var(--green)' : 'var(--red)'}">${e.type === 'earn' ? '+' : '−'}${e.amount}</td>
      <td>${esc(e.reason || '')}</td>
    </tr>`).join('') + `</tbody></table>` : `<p class="hint" style="padding:10px">${t('beastNoLedger')}</p>`;
}

window.beastPing = async (id) => {
  const res = await window.api.beastPingPeers();
  const p = res.find(x => x.id === id);
  toast(p ? `${p.name}: ${p.reachable ? p.rtt + 'ms' : 'unreachable'}` : 'peer not found', p?.reachable ? 'ok' : 'err');
  refreshBeast();
};
window.beastTask = async (id, type) => {
  const out = $(`#peerOut-${id}`);
  out.style.display = 'block';
  out.textContent = '…';
  try {
    const res = await window.api.beastDispatch(id, { type, workload: 'batch', payload: { model: 'test', prompt: 'ping' } });
    out.textContent = JSON.stringify(res.body || res, null, 2).slice(0, 800);
  } catch (e) {
    out.textContent = 'Error: ' + e.message;
  }
};

$('#btnBeastPing').addEventListener('click', async () => {
  const res = await window.api.beastPingPeers();
  const ok = res.filter(r => r.reachable).length;
  toast(`${ok}/${res.length} reachable`, ok ? 'ok' : 'err');
  refreshBeast();
});
$('#chkShare').addEventListener('change', async (e) => {
  await window.api.beastShare(e.target.checked);
  await window.api.beastMeshConfig({ shareEnabled: e.target.checked });
  toast(e.target.checked ? 'Sharing ON' : 'Sharing OFF', 'ok');
  refreshBeast();
});
$('#btnCopyToken').addEventListener('click', () => {
  navigator.clipboard.writeText($('#beastToken').value);
  toast('Token skopiowany', 'ok');
});
$('#btnSaveRates').addEventListener('click', async () => {
  await window.api.beastRates({
    earnRatePerTierPoint: parseFloat($('#rateEarn').value) || 0.5,
    spendRatePerTierPoint: parseFloat($('#rateSpend').value) || 0.8,
  });
  toast('Stawki zapisane', 'ok');
});
$('#btnSchedule').addEventListener('click', async () => {
  const res = await window.api.beastSchedule({
    workload: $('#schedWorkload').value,
    estMinutes: parseInt($('#schedMinutes').value) || 60,
  });
  const b = res.best;
  $('#schedResult').innerHTML = `
    <div class="reco-item">
      <div class="rtitle">${t('beastBest')}: ${b ? esc(b.name) : '—'} <span class="badge info">${b ? b.kind : ''}</span></div>
      <div class="rdesc">${esc(res.reasoning || '')}</div>
      ${b ? `<div class="rdesc" style="margin-top:6px">${t('beastScore')}: ${b.score} · ${t('beastRtt')}: ${b.rttMs ?? '—'}ms · ${t('beastCost')}: $${b.costPerHour || 0}/h · ${t('beastTier')}: ${b.tier}</div>` : ''}
      ${res.parallelPossible ? `<div class="badge low" style="margin-top:8px">${t('beastParallel')}</div>` : ''}
    </div>
    ${(res.alternatives || []).length ? `<h4>${t('beastAlts')}</h4>` + res.alternatives.map(a =>
      `<div class="reco-item"><div class="rtitle">${esc(a.name)} <span class="badge info">${a.kind}</span></div>
       <div class="rdesc">${t('beastScore')}: ${a.score} · ${t('beastRtt')}: ${a.rttMs ?? '—'}ms · ${t('beastCost')}: $${a.costPerHour || 0}/h</div></div>`).join('') : ''}`;
});
$('#btnSaveGuard').addEventListener('click', async () => {
  await window.api.beastGuard({
    enabled: $('#gEnabled').checked,
    killSwitch: $('#gKill').checked,
    requireAuthToken: $('#gAuth').checked,
    maxPayloadMB: parseInt($('#gMaxPayload').value) || 2048,
    maxConcurrentRemote: parseInt($('#gMaxRemote').value) || 3,
    allowedOutbound: $('#gAllowed').value.split(',').map(s => s.trim()).filter(Boolean),
    blockedOutbound: $('#gBlocked').value.split(',').map(s => s.trim()).filter(Boolean),
  });
  toast('Guard zapisany', 'ok');
  refreshBeast();
});

/* ---------- DOCTOR ---------- */
async function refreshDoctor() {
  if (activeTab !== 'doctor') return;
  const d = await window.api.intelDoctor();
  if (!d || !d.cpu) return;
  const scoreColor = d.score >= 80 ? 'var(--green)' : d.score >= 50 ? 'var(--yellow)' : 'var(--red)';
  $('#doctorScore').innerHTML = `<div class="card"><div class="label">${t('docScore')}</div><div class="value" style="color:${scoreColor};font-size:28px">${d.score}/100</div></div>`;
  $('#doctorIssues').innerHTML = (d.issues || []).length
    ? d.issues.map(i => `<div class="reco-item" style="border-left-color:${i.level === 'critical' ? 'var(--red)' : i.level === 'high' ? 'var(--yellow)' : 'var(--accent)'}"><div class="rtitle">[${i.level}] ${i.area}</div><div class="rdesc">${esc(i.msg)}</div></div>`).join('')
    : `<div class="reco-item" style="border-left-color:var(--green)"><div class="rtitle">✓</div><div class="rdesc">${t('docNoIssues')}</div></div>`;
  $('#docCpu').textContent = `${d.cpu.name}\n${d.cpu.cores}c/${d.cpu.threads}t · ${t('docLoad')} ${d.cpu.loadPct}%`;
  $('#docRam').textContent = `${d.ram.usedPct}% ${t('docUsed')}\n${(d.ram.totalGB - d.ram.freeGB).toFixed(1)}GB / ${d.ram.totalGB}GB · ${d.ram.freeGB.toFixed(1)}GB ${t('docFree')}`;
  $('#docGpu').textContent = (d.gpus || []).map(g => `${g.Name}\n${g.VRAMGB}GB · driver ${g.DriverVersion || '?'}`).join('\n\n') || '—';
  $('#docTemps').textContent = (d.temps || []).length ? d.temps.map(t => `${t.source}: ${t.celsius}°C${t.smClock ? ` · ${t.smClock}/${t.maxSmClock}MHz` : ''}${t.powerW ? ` · ${t.powerW}W` : ''}`).join('\n') : t('docNoTemp');
  $('#docDisks').textContent = (d.disks || []).map(x => `${x.FriendlyName}: ${x.MediaType} · ${x.HealthStatus} · ${x.BusType}`).join('\n') + (d.reliability || []).map(r => `\nReliability: temp ${r.Temperature}°C · wear ${r.Wear}% · ${r.PowerOnHours}h`).join('');
  $('#docNet').textContent = d.network?.wifi ? d.network.wifi.slice(0, 400) : (d.network?.ips || '—');
}
$('#btnDoctorScan').addEventListener('click', refreshDoctor);

/* ---------- INTEL: Autopilot ---------- */
async function refreshAutopilot() {
  const ap = await window.api.intelAutopilotGet();
  $('#apEnabled').checked = !!ap.enabled;
  $('#apLevel').value = ap.level || 'manual';
  const rules = ap.rules || {};
  $('#apRules').innerHTML = Object.keys(rules).map(k =>
    `<label><input type="checkbox" data-rule="${k}" ${rules[k] ? 'checked' : ''}> ${t('intRule' + k.charAt(0).toUpperCase() + k.slice(1)) || k}</label>`).join('');
}
$('#btnApScan').addEventListener('click', async () => {
  const res = await window.api.intelAutopilotScan();
  $('#apRecs').innerHTML = (res.recommendations || []).length
    ? res.recommendations.map(r => `<div class="reco-item"><div class="rtitle">[${r.level}] ${esc(r.title)}</div><div class="rdesc">${esc(r.detail || '')}</div>${r.action ? `<button class="btn" style="margin-top:8px;padding:4px 10px;font-size:11px" onclick="apAction('${esc(JSON.stringify(r.action))}')">${esc(r.action.label || '→')}</button>` : ''}</div>`).join('')
    : `<div class="reco-item"><div class="rdesc">${t('intAutoNoRecs')}</div></div>`;
});
$('#btnApSave').addEventListener('click', async () => {
  const rules = {};
  $$('#apRules input[data-rule]').forEach(cb => rules[cb.dataset.rule] = cb.checked);
  await window.api.intelAutopilotSet({ enabled: $('#apEnabled').checked, level: $('#apLevel').value, rules });
  toast('Autopilot zapisany', 'ok');
});
window.apAction = async (actionJson) => {
  const action = JSON.parse(actionJson);
  const exec = await window.api.intelAutopilotAction(action);
  if (!exec) { toast('Brak akcji', 'err'); return; }
  if (exec.kind === 'kill_process') { await window.api.sysKillProcess(exec.pid); toast('Proces zabity', 'ok'); }
  else if (exec.kind === 'run_tweak') { await window.api.optRun(exec.tweakId); toast(exec.tweakId + ' OK', 'ok'); }
};

/* ---------- INTEL: Game Mode ---------- */
async function refreshGameMode() {
  const g = await window.api.intelGameGet();
  $('#gmEnabled').checked = !!g.enabled;
  $('#gmCustom').value = (g.customPatterns || []).join(',');
  const st = await window.api.intelGameStatus();
  $('#gmStatus').textContent = st.active ? `🎮 ${st.active.name} (PID ${st.active.pid}) — ${Math.round((Date.now() - st.active.since) / 1000)}s` : t('intGameNone');
}
$('#btnGmSave').addEventListener('click', async () => {
  const custom = $('#gmCustom').value.split(',').map(s => s.trim()).filter(Boolean);
  await window.api.intelGameSet({ enabled: $('#gmEnabled').checked, customPatterns: custom });
  toast('Game Mode zapisany', 'ok');
});

/* ---------- INTEL: Power profiles ---------- */
window.powerProfile = async (p) => {
  const map = {
    gaming: ['game_mode_on', 'game_dvr_off', 'power_high_performance', 'power_processor_boost', 'hags_on', 'network_throttling_off', 'system_responsiveness', 'gpu_priority'],
    performance: ['power_high_performance', 'power_processor_boost', 'power_usb_suspend_off'],
    balanced: ['mode_eco'],
    eco: ['mode_eco'],
    silent: ['power_silent'],
  };
  const ids = map[p] || [];
  toast(`Profile ${p}: ${ids.length} tweaków…`, '');
  const results = await window.api.optRunAll(ids);
  const ok = results.filter(r => r.ok).length;
  toast(`Profil ${p}: ${ok}/${results.length}`, ok === results.length ? 'ok' : 'err');
};

/* ---------- INTEL: Startup ---------- */
$('#btnStartupList').addEventListener('click', async () => {
  const list = await window.api.intelStartupList();
  $('#startupList').innerHTML = list.length ? list.map(e => {
    const imp = e.impact || { score: 30, label: '?' };
    const col = imp.score >= 70 ? 'var(--red)' : imp.score >= 50 ? 'var(--yellow)' : 'var(--green)';
    return `<div class="opt-item" style="padding:8px 12px">
      <div class="info"><div class="name" style="font-size:12.5px">${esc(e.name)}</div><div class="desc" style="font-size:11px">${esc((e.command || '').slice(0, 90))}</div></div>
      <span class="badge" style="background:${col}22;color:${col}">${imp.label}</span>
      <button class="btn" style="padding:4px 10px;font-size:11px" onclick="startupToggle('${esc(e.name).replace(/'/g, "\\'")}', '${esc(e.hive)}', '${esc(e.key)}', this)">⏻</button>
    </div>`;
  }).join('') : '<p class="hint">—</p>';
});
window.startupToggle = async function (name, hive, key, btn) {
  // rebuild minimal entry — isEnabled check via list is complex; toggle blindly
  const entry = { name, hive, key, command: '' };
  // we need command for folder restore — get from list cache
  const cached = window._startupCache || [];
  const full = cached.find(x => x.name === name && x.hive === hive && x.key === key) || entry;
  if (!window._startupState) window._startupState = {};
  const id = hive + '|' + key + '|' + name;
  const cur = window._startupState[id] !== undefined ? window._startupState[id] : true;
  const res = await window.api.intelStartupToggle(full, !cur);
  if (res.ok) {
    window._startupState[id] = !cur;
    toast(`${name}: ${!cur ? (getLang() === 'pl' ? 'włączony' : 'enabled') : (getLang() === 'pl' ? 'wyłączony' : 'disabled')}`, 'ok');
    if (!cur) { const row = btn.closest('.opt-item'); if (row) row.style.opacity = '.4'; }
    else { const row = btn.closest('.opt-item'); if (row) row.style.opacity = '1'; }
  } else toast('Błąd: ' + (res.error || ''), 'err');
};
// cache startup list for toggles
const _origStartupClick = $('#btnStartupList').onclick;
$('#btnStartupList').addEventListener('click', async () => {
  const list = await window.api.intelStartupList();
  window._startupCache = list;
});

/* ---------- INTEL: Disk ---------- */
$('#btnDiskAnalyze').addEventListener('click', async () => {
  $('#diskResult').innerHTML = '<p class="hint">Analizuję… (może potrwać)</p>';
  const d = await window.api.intelDiskFull();
  $('#diskResult').innerHTML = `
    <h4>${t('intDiskDrives')}</h4>
    ${(d.drives || []).map(x => `<div class="rdesc">${x.Name}: ${x.UsedGB}GB used / ${x.FreeGB}GB ${t('intDiskFree')} (${x.FreePct}%)</div>`).join('')}
    <h4>${t('intDiskWarnings')}</h4>
    ${(d.warnings || []).length ? d.warnings.map(w => `<div class="reco-item" style="border-left-color:${w.level === 'critical' ? 'var(--red)' : 'var(--yellow)'}"><div class="rdesc">${esc(w.msg)}</div></div>`).join('') : '<div class="rdesc">—</div>'}
    <h4>${t('intDiskBigFiles')}</h4>
    ${(d.bigFiles || []).slice(0, 10).map(f => `<div class="rdesc">${f.SizeMB}MB — ${esc(f.FullName)}</div>`).join('') || '<div class="rdesc">—</div>'}
    <h4>${t('intDiskBigFolders')}</h4>
    ${(d.bigFolders || []).slice(0, 10).map(f => `<div class="rdesc">${f.sizeGB}GB — ${esc(f.path)}</div>`).join('') || '<div class="rdesc">—</div>'}
    <div class="rdesc" style="margin-top:8px">${t('intDiskTemp')}: ${d.tempFilesMB}MB</div>`;
});

/* ---------- INTEL: Network ---------- */
$('#btnNetTest').addEventListener('click', async () => {
  $('#netResult').innerHTML = '<p class="hint">Testuję… (ping ×30)</p>';
  const r = await window.api.intelNetTest();
  const fmt = (p) => p.error ? `❌ ${p.error}` : `${p.avgMs}ms avg · ${p.jitterMs}ms jitter · ${p.lossPct}% loss [${p.grade}]`;
  $('#netResult').innerHTML = `
    <div class="rdesc"><b>${t('intNetGateway')}:</b> ${fmt(r.gateway)}</div>
    <div class="rdesc"><b>${t('intNetCloudflare')}:</b> ${fmt(r.cloudflare)}</div>
    <div class="rdesc"><b>${t('intNetGoogle')}:</b> ${fmt(r.google)}</div>
    <div class="rdesc"><b>${t('intNetDns')}:</b> ${r.dns.ok ? r.dns.ms + 'ms → ' + r.dns.address : '❌ ' + r.dns.error}</div>
    ${(r.issues || []).map(i => `<div class="reco-item" style="border-left-color:${i.level === 'high' ? 'var(--red)' : 'var(--yellow)'};margin-top:6px"><div class="rdesc">${esc(i.msg)}</div></div>`).join('')}
    <details style="margin-top:8px"><summary class="hint">Wi-Fi / interfejsy</summary><pre class="status-box" style="margin-top:6px">${esc((r.wifi || '') + '\n' + (r.interfaces || '')).slice(0, 1500)}</pre></details>`;
});

/* ---------- INTEL: Drivers ---------- */
$('#btnDriversScan').addEventListener('click', async () => {
  $('#driversResult').innerHTML = '<p class="hint">Skanuję… (może potrwać)</p>';
  const d = await window.api.intelDriversScan();
  $('#driversResult').innerHTML = `
    <div class="rdesc">${d.driverCount} ${t('intDriversCount')}</div>
    <h4>${t('intDriversProblems')}</h4>
    ${(d.problemDevices || []).length ? d.problemDevices.map(p => `<div class="reco-item" style="border-left-color:var(--red)"><div class="rtitle">${esc(p.FriendlyName)}</div><div class="rdesc">${p.Class} · ${p.Status}</div></div>`).join('') : `<div class="rdesc">${t('intDriversNone')}</div>`}
    <h4>${t('intDriversPending')}</h4>
    ${(d.pendingDriverUpdates || []).length ? d.pendingDriverUpdates.map(u => `<div class="reco-item"><div class="rdesc">${esc(u)}</div></div>`).join('') : '<div class="rdesc">—</div>'}`;
});

/* ---------- INTEL: Privacy ---------- */
async function refreshPrivacy() {
  const p = await window.api.intelPrivacyScore();
  const col = p.score >= 80 ? 'var(--green)' : p.score >= 50 ? 'var(--yellow)' : 'var(--red)';
  $('#privacyScore').innerHTML = `<div class="big" style="color:${col}">${p.score}/100</div>`;
  $('#privacyIssues').innerHTML = (p.issues || []).length
    ? p.issues.map(i => `<div class="reco-item" style="border-left-color:${i.level === 'critical' ? 'var(--red)' : 'var(--yellow)'}"><div class="rdesc">${esc(i.msg)}</div></div>`).join('')
    : '<div class="reco-item" style="border-left-color:var(--green)"><div class="rdesc">OK</div></div>';
}

/* ---------- INTEL: refresh all ---------- */
async function refreshIntel() {
  if (activeTab !== 'intel') return;
  await Promise.all([refreshAutopilot(), refreshGameMode(), refreshPrivacy()]);
}

/* ---------- TOOLS ---------- */
window.api.onBenchProgress(({ test, status }) => {
  $('#benchResult').innerHTML = `<p class="hint">${t('toolsBenchRunning')}: ${test}…</p>`;
});
$('#btnBenchRun').addEventListener('click', async () => {
  $('#benchResult').innerHTML = '<p class="hint">Uruchamiam…</p>';
  const r = await window.api.intelBenchRun();
  const last = r.entry.results;
  $('#benchResult').innerHTML = last.map(x => x.error ? `<div class="rdesc">${x.test}: ${x.error}</div>` :
    `<div class="card" style="margin:6px 0"><div class="label">${x.test.toUpperCase()}</div><div class="value">${x.score} ${x.unit || ''}</div><div class="desc" style="color:var(--muted);font-size:11px">${x.detail || ''}</div></div>`).join('');
  if (r.previous) {
    const cmp = await window.api.intelBenchCompare();
    if (cmp.enough) {
      $('#benchResult').innerHTML += `<h4>${t('toolsBenchBefore')} → ${t('toolsBenchAfter')}</h4>` +
        Object.entries(cmp.diffs).map(([k, v]) =>
          `<div class="reco-item"><div class="rtitle">${k.toUpperCase()}: ${v.before} → ${v.after} ${v.unit}</div>
           <div class="rdesc" style="color:${v.deltaPct >= 0 ? 'var(--green)' : 'var(--red)'}">${v.deltaPct >= 0 ? '+' : ''}${v.deltaPct}% ${t('toolsBenchDelta')}</div></div>`).join('');
    }
  }
  const hist = await window.api.intelBenchHistory();
  $('#benchHistory').innerHTML = hist.slice(-5).reverse().map(h =>
    `<div class="rdesc">${new Date(h.at).toLocaleString()} — ${h.results.map(r => `${r.test}:${r.score}`).join(' · ')}</div>`).join('');
});
$('#btnBenchCompare').addEventListener('click', async () => {
  const cmp = await window.api.intelBenchCompare();
  if (!cmp.enough) { toast('Za mało testów do porównania', 'err'); return; }
  $('#benchResult').innerHTML = Object.entries(cmp.diffs).map(([k, v]) =>
    `<div class="reco-item"><div class="rtitle">${k.toUpperCase()}: ${v.before} → ${v.after}</div>
     <div class="rdesc" style="color:${v.deltaPct >= 0 ? 'var(--green)' : 'var(--red)'}">${v.deltaPct >= 0 ? '+' : ''}${v.deltaPct}%</div></div>`).join('');
});

/* Rescue */
async function refreshRescue() {
  const applied = await window.api.intelRescueApplied();
  const ids = Object.keys(applied);
  $('#rescueApplied').innerHTML = ids.length ? ids.map(id =>
    `<div class="opt-item" style="padding:6px 10px"><div class="info"><div class="name" style="font-size:12px">${optName(id, id)}</div></div><button class="btn" style="padding:3px 8px;font-size:10px" onclick="revertOpt('${id}')">↩</button></div>`).join('')
    : '<p class="hint">—</p>';
  const backups = await window.api.intelRescueList();
  $('#rescueBackups').innerHTML = backups.length ? backups.map(b =>
    `<div class="opt-item" style="padding:6px 10px"><div class="info"><div class="name" style="font-size:12px">${esc(b.label || b.dir)}</div><div class="desc">${new Date(b.at).toLocaleString()} · ${b.files?.length || 0} plików</div></div><button class="btn" style="padding:3px 8px;font-size:10px" onclick="restoreBackup('${esc(b.dir)}')">↩</button></div>`).join('')
    : '<p class="hint">—</p>';
}
window.restoreBackup = async (dir) => {
  if (!confirm('Przywrócić backup? Nadpisze bieżące ustawienia.')) return;
  const r = await window.api.intelRescueRestore(dir);
  toast(r.ok ? 'Backup przywrócony' : 'Błąd', r.ok ? 'ok' : 'err');
};
$('#btnRescueBackup').addEventListener('click', async () => {
  const r = await window.api.intelRescueBackup('manual');
  toast(r.ok ? `Backup: ${r.files.length} plików` : 'Błąd', r.ok ? 'ok' : 'err');
  refreshRescue();
});
$('#btnRescuePoint').addEventListener('click', async () => {
  const r = await window.api.intelRescueRestorePoint('PCOptimizer pre-change');
  toast(r.ok ? 'Punkt przywracania utworzony' : 'Błąd: ' + r.output, r.ok ? 'ok' : 'err');
});
$('#btnRescueReport').addEventListener('click', async () => {
  const r = await window.api.intelRescueReport();
  toast(`${r.os} · ${r.cpu} · ${r.ramGB}GB · uptime ${r.uptimeH}h`, '');
});

/* BEAST AI */
$('#btnBeastAi').addEventListener('click', async () => {
  const btn = $('#btnBeastAi');
  btn.disabled = true; btn.textContent = '…';
  $('#aiResult').innerHTML = '<p class="hint">Analizuję cały system…</p>';
  const r = await window.api.intelBeastAi();
  btn.disabled = false; btn.textContent = '🧠';
  const impactCol = { critical: 'var(--red)', high: 'var(--yellow)', medium: 'var(--accent)', low: 'var(--muted)' };
  $('#aiResult').innerHTML = `
    <div class="reco-item"><div class="rtitle">Health score: ${r.scan.score}/100</div><div class="rdesc">${r.scan.issues.length} problemów</div></div>
    <h4>${t('toolsAiPlan')} (${r.plan.length})</h4>
    ${r.plan.length ? r.plan.map(p => `<div class="reco-item">
      <div class="rtitle">${p.action === 'tweak' ? '🔧' : 'ℹ️'} ${optName(p.id, p.id)}</div>
      <div class="rdesc">${esc(p.reason)}</div>
      <div class="rdesc" style="color:${impactCol[p.impact] || 'var(--muted)'}">${t('toolsAiImpact')}: ${p.impact}</div>
      ${p.action === 'tweak' ? `<button class="btn primary" style="margin-top:8px;padding:5px 12px;font-size:11px" onclick="runOpt('${p.id}')">${t('optRun')}</button>` : ''}
    </div>`).join('') : `<div class="reco-item"><div class="rdesc">${t('toolsAiNoPlan')}</div></div>`}
    <div class="btn-row"><button class="btn primary" onclick="applyAiPlan()">${t('toolsAiApply')}</button></div>`;
  window._aiPlan = r.plan;
});
window.applyAiPlan = async () => {
  const tweaks = (window._aiPlan || []).filter(p => p.action === 'tweak').map(p => p.id);
  if (!tweaks.length) return;
  const results = await window.api.optRunAll(tweaks);
  const ok = results.filter(r => r.ok).length;
  toast(`Plan: ${ok}/${results.length} OK`, ok === results.length ? 'ok' : 'err');
};

async function refreshTools() {
  if (activeTab !== 'tools') return;
  refreshRescue();
}

/* ---------- logi ---------- */
async function refreshLog() {
  $('#logView').textContent = await window.api.readLog() || t('logEmpty');
  $('#logView').scrollTop = $('#logView').scrollHeight;
}
$('#btnRefreshLog').addEventListener('click', refreshLog);
$('#btnClearLogView').addEventListener('click', () => { $('#logView').textContent = ''; });

/* ---------- init + polling ---------- */
applyI18n();
(async () => {
  await refreshDash();
  await refreshOpt();
  setInterval(() => {
    if (activeTab === 'dashboard') refreshDash();
    if (activeTab === 'gpu') refreshGpu();
    if (activeTab === 'turbo') refreshProcs();
    if (activeTab === 'beast') refreshBeast();
    if (activeTab === 'doctor') refreshDoctor();
  }, 30000);
})();
