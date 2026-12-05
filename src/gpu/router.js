// Task router: decides where a workload should run.
// Returns a recommendation { target: 'local'|'remote'|'stream', reason, estCostPerHour }.

const LOCAL_LIMITS = {
  // rough capability of an iGPU laptop: small quantized models, low-res rendering
  llmMaxParamsQ4: 8,      // ~8B Q4 on shared memory
  sdMaxResolution: '512x512',
  blenderSamples: 64,
  videoMaxRes: '1080p30',
};

const WORKLOADS = [
  { id: 'llm', patterns: [/ollama/i, /llama/i, /lmstudio/i, /kobold/i, /text-generation/i, /vllm/i, /comfyui/i, /stable.?diffusion/i, /fooocus/i, /automatic1111/i, /pinokio/i], label: 'LLM / generative AI' },
  { id: 'render3d', patterns: [/blender/i, /cinema.?4d/i, /maya/i, /3ds ?max/i, /unreal/i, /unity/i], label: 'Render 3D / silnik gry' },
  { id: 'video', patterns: [/ffmpeg/i, /handbrake/i, /davinci/i, /resolve/i, /obs/i, /shotcut/i, /premiere/i], label: 'Wideo / enkodowanie' },
  { id: 'game', patterns: [/steam/i, /epicgames/i, /battle\.net/i, /riot/i, /easeus.*game/i, /\.exe$/i], label: 'Gra' },
  { id: 'cad', patterns: [/autocad/i, /solidworks/i, /fusion360/i, /sketchup/i, /rhino/i, /catia/i, /inventor/i], label: 'CAD' },
  { id: 'browser', patterns: [/chrome/i, /msedge/i, /firefox/i], label: 'Przeglądarka' },
];

function detectWorkload(text) {
  const s = String(text || '');
  for (const w of WORKLOADS) if (w.patterns.some(p => p.test(s))) return w;
  return { id: 'other', label: 'Inne', patterns: [] };
}

function recommend(workloadId, opts = {}) {
  const { hasRemote = false, hasHomePC = false, isOnline = true } = opts;
  switch (workloadId) {
    case 'llm':
      if (hasRemote) return { target: 'remote', reason: 'Duży model wymaga VRAM — wynajęty GPU daje 32 GB i realną prędkość.', estCostPerHour: 0.72 };
      return { target: 'local', reason: `iGPU: tylko modele ≤${LOCAL_LIMITS.llmMaxParamsQ4}B w Q4 na CPU/współdzielonej pamięci.`, estCostPerHour: 0 };
    case 'render3d':
      if (hasRemote || hasHomePC) return { target: 'remote', reason: 'Render GPU jest 10–50× szybszy na zdalnym RTX.', estCostPerHour: hasRemote ? 0.72 : 0 };
      return { target: 'local', reason: 'iGPU: tylko podgląd, finalny render na CPU będzie wolny.', estCostPerHour: 0 };
    case 'video':
      if (hasRemote || hasHomePC) return { target: 'remote', reason: 'NVENC/QuickSync na zdalnym GPU znacznie przyspiesza enkodowanie.', estCostPerHour: hasRemote ? 0.72 : 0 };
      return { target: 'local', reason: 'CPU encode: obsługa 1080p, dłuższe rendery.', estCostPerHour: 0 };
    case 'game':
      if (hasRemote || hasHomePC) return { target: 'stream', reason: 'Streaming (Sunshine/Moonlight lub GeForce NOW) daje realną jakość RTX przy dobrym łączu.', estCostPerHour: hasRemote ? 0.72 : 0 };
      return { target: 'local', reason: 'Offline — tylko lokalny fallback: niższa rozdzielczość, FSR, zamknięcie procesów w tle.', estCostPerHour: 0 };
    case 'cad':
      if (hasRemote || hasHomePC) return { target: 'stream', reason: 'Zdalny pulpitu z GPU może działać, ale opóźnienie psuje precyzyjną pracę.', estCostPerHour: 0 };
      return { target: 'local', reason: 'CAD wymaga niskiego opóźnienia — praca lokalna.', estCostPerHour: 0 };
    default:
      return { target: 'local', reason: 'Brak powodu do offloadu.', estCostPerHour: 0 };
  }
}

module.exports = { detectWorkload, recommend, LOCAL_LIMITS };
