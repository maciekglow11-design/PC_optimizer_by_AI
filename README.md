# PC Optimizer — Beast Edition

Windows application (Electron) — a performance platform for weaker laptops:

1. **System optimizations** — ~50 tweaks across categories: disk cleanup, startup, services, registry/system, games & performance, network, power. Every tweak has a description, risk level, and (where possible) a revert button.
2. **Turbo Mode** — "Beast Mode" / "Eco Mode" presets + a process manager (CPU/RAM, kill, priorities).
3. **GPU Cloud** — rent GPU instances via the RunPod / Vast.ai APIs + cost guard.
4. **GPU Emulator** — local server compatible with the Ollama API (`127.0.0.1:11435`) forwarding requests to a remote GPU.
5. **BEAST Engine** — LAN GPU mesh (UDP discovery + token-authenticated API), task scheduler, BEAST credit exchange, task guard.
6. **Hardware Doctor** — CPU/GPU/RAM/disk/temperature diagnostics + health score and bottleneck analysis.
7. **Intelligence** — Performance Autopilot, Smart Game Mode, Power profiles, Startup/Disk/Network/Driver/Privacy Intelligence.
8. **Tools** — BEAST AI (analyze & improve), Benchmark Lab (tests + BEFORE/AFTER history), Rescue Center (backup + restore + system restore point).

UI language: Polish / English (🌐 toggle in the sidebar, persisted in localStorage).

## Running

```powershell
npm install
npm start
```

Best run **as administrator** (most system tweaks require it). The dashboard shows admin status.

Note: `package.json` contains `allowScripts` for electron — if the postinstall is blocked, the Electron binary must be extracted manually (see `node_modules/electron/dist`).

## Security

- Tweaks are never run automatically — each requires a click.
- Risk levels: `low`, `medium`, `high`, `info`. "Run safe set" only runs low/medium.
- All registry changes have a `revert` script.
- GPU API keys and configuration are stored in `%APPDATA%\pc-optimizer\`.
- BEAST mesh: API on `0.0.0.0:17890` requires a token + IP allowlist (Beast Guard), UDP discovery on `17891`.
- **Note:** the app is not code-signed — Windows SmartScreen may warn.

## GPU module — how it works

1. **GPU Cloud** tab → enter a RunPod or Vast.ai API key → Rent instance.
2. Once status is `running`, copy the `remoteUrl` (e.g. `http://1.2.3.4:11434`).
3. **GPU Emulator** tab → paste the URL → Start. Or click **⤵ remote** on the instance.
4. In Ollama/LM Studio set the endpoint to `http://127.0.0.1:11435`.

## BEAST Engine — how it works

- On each computer in the LAN, enable **Share power** in the Beast Engine tab — use the **same token** on both machines.
- The scheduler (`src/gpu/scheduler.js`) scores backends: local / LAN / cloud by GPU tier, RTT, cost, and history.
- Exchange (`src/gpu/exchange.js`) — BEAST credits: you earn for sharing power, spend on using others'.
- Guard (`src/gpu/guard.js`) — task-type allow/block lists, limits, audit log.

## Structure

```
main.js               — Electron main, IPC
preload.js            — contextBridge bridge
src/optimizations.js  — tweak catalog + PowerShell runner (lazy state)
src/gpu/              — cloud GPU, mesh, scheduler, exchange, guard, Ollama proxy
src/intel/            — doctor, bench, autopilot, gamemode, startup, disk, net,
                        drivers, privacy, rescue
src/ui/               — interface (HTML/CSS/JS) + PL/EN i18n
```

## Known limitations

- GPU provider integrations use real API endpoints but have not been tested on live paid accounts — test on a small instance first.
- GPU costs are estimates; the actual bill is with the provider.
- Mesh works on LAN (internet requires manual port forwarding); no end-to-end encryption (token + allowlist).
- `ollama_generate` on a peer requires local Ollama on that host.
- Game streaming (Sunshine/Moonlight) is a separate workflow — the mesh only advertises capability.
- Benchmarks are real (CPU/disk/RAM) but do not cover the GPU.
