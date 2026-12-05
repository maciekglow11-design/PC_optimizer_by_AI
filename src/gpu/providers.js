// GPU rental providers. Real HTTP calls against public APIs.
// RunPod: GraphQL API (api.runpod.io/graphql)
// Vast.ai: REST API (console.vast.ai/api/v0)
// Both require an API key configured in Settings → GPU Cloud.

const https = require('https');
const http = require('http');

function request(method, url, { headers = {}, body = null, timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const data = body ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
    const req = lib.request({
      hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search, method,
      headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}), ...headers },
      timeout,
    }, res => {
      let buf = '';
      res.on('data', d => buf += d);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(buf) }); }
        catch { resolve({ status: res.statusCode, text: buf }); }
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

/* ---------------- RunPod ---------------- */
// Docs: https://docs.runpod.io/api-reference — GraphQL endpoint.
// createPod mutation requires: name, imageName (docker image with ollama/comfyui),
// gpuTypeId, cloudType, volumeInGb optional. Returns pod id.
async function runpodCreate(apiKey, { name, image, gpuType, diskGb = 50 }) {
  const query = `mutation { podFindAndDeployOnDemand(input: { cloudType: ALL, gpuCount: 1, volumeInGb: ${diskGb}, containerDiskInGb: 30, gpuTypeId: "${gpuType}", name: "${name}", imageName: "${image}", ports: "8888/http,11434/http" }) { id imageName desiredStatus } }`;
  const r = await request('POST', 'https://api.runpod.io/graphql', {
    headers: { Authorization: `Bearer ${apiKey}` }, body: { query },
  });
  const pod = r.json?.data?.podFindAndDeployOnDemand;
  if (!pod?.id) throw new Error(`RunPod: ${JSON.stringify(r.json).slice(0, 300)}`);
  return { id: pod.id, provider: 'runpod', gpuType, image, status: 'deploying', costPerHour: null, createdAt: Date.now(), name };
}

async function runpodStatus(apiKey, podId) {
  const query = `{ pod(input: { podId: "${podId}" }) { id desiredStatus runtime { ports { ip isIpPublic privatePort publicPort type } gpus { id gpuUtilPercent memoryUtilPercent } } machine { gpuDisplayName } costPerHr } }`;
  const r = await request('POST', 'https://api.runpod.io/graphql', {
    headers: { Authorization: `Bearer ${apiKey}` }, body: { query }, timeout: 15000,
  });
  return r.json?.data?.pod || null;
}

async function runpodDestroy(apiKey, podId) {
  const query = `mutation { podTerminate(input: { podId: "${podId}" }) }`;
  const r = await request('POST', 'https://api.runpod.io/graphql', {
    headers: { Authorization: `Bearer ${apiKey}` }, body: { query },
  });
  return r.json;
}

async function runpodList(apiKey) {
  const query = `{ myself { pods { id name desiredStatus costPerHr machineId } } }`;
  const r = await request('POST', 'https://api.runpod.io/graphql', {
    headers: { Authorization: `Bearer ${apiKey}` }, body: { query }, timeout: 20000,
  });
  return r.json?.data?.myself?.pods || [];
}

/* ---------------- Vast.ai ---------------- */
// Docs: https://vast.ai/docs/api — REST at console.vast.ai/api/v0
async function vastSearchOffers(apiKey, { gpuName = 'RTX 5090', maxPrice = 1.25, diskGb = 50 } = {}) {
  const q = new URLSearchParams({
    q: JSON.stringify({ gpu_name: { eq: gpuName }, num_gpus: { eq: 1 }, verified: { eq: true }, rentable: { eq: true }, dph_total: { lte: maxPrice }, disk_space: { gte: diskGb } }),
    order: 'dph_total', type: 'on-demand', limit: '10',
  });
  const r = await request('GET', `https://console.vast.ai/api/v0/bundles/?${q}`, {
    headers: { Authorization: `Bearer ${apiKey}` }, timeout: 20000,
  });
  return r.json?.offers || [];
}

async function vastCreate(apiKey, { offerId, image, diskGb = 50, label = 'pcopt' }) {
  const body = {
    client_id: 'me', image, disk: diskGb, label,
    env: '-p 11434:11434 -p 8188:8188',
    runtype: 'ssh_direc ssh_proxy',
    cancel_unavail: true,
  };
  const r = await request('PUT', `https://console.vast.ai/api/v0/asks/${offerId}/`, {
    headers: { Authorization: `Bearer ${apiKey}` }, body, timeout: 30000,
  });
  if (!r.json?.success) throw new Error(`Vast.ai: ${JSON.stringify(r.json).slice(0, 300)}`);
  return { id: String(r.json.new_contract), provider: 'vast', offerId, image, status: 'provisioning', costPerHour: null, createdAt: Date.now() };
}

async function vastStatus(apiKey, instanceId) {
  const r = await request('GET', `https://console.vast.ai/api/v0/instances/${instanceId}/`, {
    headers: { Authorization: `Bearer ${apiKey}` }, timeout: 15000,
  });
  return r.json;
}

async function vastDestroy(apiKey, instanceId) {
  const r = await request('DELETE', `https://console.vast.ai/api/v0/instances/${instanceId}/`, {
    headers: { Authorization: `Bearer ${apiKey}` }, timeout: 15000,
  });
  return r.json;
}

async function vastList(apiKey) {
  const r = await request('GET', 'https://console.vast.ai/api/v0/instances/', {
    headers: { Authorization: `Bearer ${apiKey}` }, timeout: 20000,
  });
  return r.json?.instances || [];
}

module.exports = {
  runpod: { create: runpodCreate, status: runpodStatus, destroy: runpodDestroy, list: runpodList },
  vast: { create: vastCreate, status: vastStatus, destroy: vastDestroy, list: vastList, searchOffers: vastSearchOffers },
  request,
};
