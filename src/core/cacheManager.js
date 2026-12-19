import { MODEL_CONFIG } from '../config/models.config.js';

const ACTIVE_CACHES = new Set([
  'transformers-cache',
  'ai-paint-diffusion-v1',
  'ai-paint-shell-v1',
]);

function extractRepoName(urlStr) {
  try {
    const u = new URL(urlStr);
    const parts = u.pathname.split('/').filter(Boolean);
    if (u.hostname.includes('huggingface.co') && parts.length >= 2) {
      return `${parts[0]}/${parts[1]}`;
    }
    return u.hostname + u.pathname;
  } catch {
    return urlStr;
  }
}

export async function inspectCachedModels(caps) {
  const usableRepos = new Set();
  for (const v of MODEL_CONFIG.vlmModels) {
    if (v.hfId && (!v.requiresGPU || caps.hasRealGPU)) usableRepos.add(v.hfId);
  }
  for (const img of MODEL_CONFIG.imageModels) {
    if (!img.requiresGPU || caps.hasRealGPU) {
      if (img.unet) usableRepos.add(extractRepoName(img.unet));
      if (img.hfBaseUrl && !img.hfBaseUrl.includes('YOUR_HF_USERNAME')) {
        usableRepos.add(extractRepoName(img.hfBaseUrl));
      }
      if (img.tokenizerId) usableRepos.add(img.tokenizerId);
    }
  }
  usableRepos.add(MODEL_CONFIG.gatekeeper.routerModel);
  usableRepos.add(MODEL_CONFIG.gatekeeper.safetyModel);

  let usedMB = null;
  let freeMB = null;
  if (navigator.storage?.estimate) {
    try {
      const { quota = 0, usage = 0 } = await navigator.storage.estimate();
      usedMB = Math.round(usage / (1024 * 1024));
      freeMB = Math.floor((quota - usage) / (1024 * 1024));
    } catch {
      // ignore
    }
  }

  const groups = new Map();
  const cacheNames = await caches.keys();

  for (const cacheName of cacheNames) {
    const cache = await caches.open(cacheName);
    const requests = await cache.keys();
    for (const req of requests) {
      const repo = extractRepoName(req.url);
      const isLegacyCache = !ACTIVE_CACHES.has(cacheName);
      const isCompatible = !isLegacyCache && (cacheName === 'ai-paint-shell-v1' || usableRepos.has(repo));
      const key = `${cacheName}::${repo}`;

      if (!groups.has(key)) {
        groups.set(key, {
          key,
          cacheName,
          repo,
          files: [],
          usable: isCompatible,
          knownBytes: 0,
        });
      }
      const g = groups.get(key);
      g.files.push(req);

      const res = await cache.match(req);
      const len = Number(res?.headers?.get('content-length')) || 0;
      g.knownBytes += len;
    }
  }

  return { usedMB, freeMB, groups: Array.from(groups.values()) };
}

export async function deleteModelGroup(group) {
  const cache = await caches.open(group.cacheName);
  for (const req of group.files) await cache.delete(req);
  if ((await cache.keys()).length === 0) await caches.delete(group.cacheName);
}

export async function deleteUnusedGroups(caps) {
  const info = await inspectCachedModels(caps);
  for (const g of info.groups) {
    if (!g.usable) await deleteModelGroup(g);
  }
}

export async function clearAllModelCaches() {
  for (const name of await caches.keys()) await caches.delete(name);
}
