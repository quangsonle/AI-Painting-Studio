import { MODEL_CONFIG } from '../config/models.config.js';

export async function detectCapabilities() {
  let adapter = null;
  if (navigator.gpu) {
    try {
      adapter = await navigator.gpu.requestAdapter();
    } catch {
      adapter = null;
    }
  }

  const isFallback = Boolean(adapter?.info?.isFallbackAdapter ?? adapter?.isFallbackAdapter);
  const hasRealGPU = Boolean(adapter && !isFallback);
  const hasFP16 = Boolean(adapter?.features?.has('shader-f16'));
  const maxBufferMB = adapter?.limits?.maxBufferSize
    ? Math.floor(adapter.limits.maxBufferSize / (1024 * 1024))
    : 0;

  let chromeNanoAvailable = false;
  if (typeof globalThis.LanguageModel !== 'undefined') {
    try {
      const avail = await globalThis.LanguageModel.availability({
        expectedInputs: [{ type: 'image' }, { type: 'text', languages: ['en'] }],
        expectedOutputs: [{ type: 'text', languages: ['en'] }],
      });
      chromeNanoAvailable = avail !== 'unavailable';
    } catch {
      chromeNanoAvailable = false;
    }
  }

  let hasServerImageModel = false;
  let serverModelName = null;
  try {
    const probeUrl = `${import.meta.env.BASE_URL}image_model/unet/model.onnx`;
    const res = await fetch(probeUrl, { method: 'HEAD' });
    const ct = res.headers.get('content-type') || '';
    const len = Number(res.headers.get('content-length')) || 0;
    hasServerImageModel = res.ok && !ct.includes('text/html') && len > 10000;
    if (hasServerImageModel) {
      const metaRes = await fetch(`${import.meta.env.BASE_URL}image_model/model_meta.json`);
      if (metaRes.ok && metaRes.headers.get('content-type')?.includes('application/json')) {
        const meta = await metaRes.json();
        if (meta?.name) serverModelName = String(meta.name);
      }
    }
  } catch {
    hasServerImageModel = false;
  }

  const mbCfg = MODEL_CONFIG.imageModels.find((m) => m.id === 'diff_magicbrush_int8');
  const mbHfReady = Boolean(mbCfg?.hfBaseUrl && !mbCfg.hfBaseUrl.includes('YOUR_HF_USERNAME'));

  const ramGB = typeof navigator.deviceMemory === 'number' ? navigator.deviceMemory : null;
  const cores = navigator.hardwareConcurrency || 1;
  const wasmThreads = self.crossOriginIsolated ? Math.min(cores, 4) : 1;

  let storageFreeMB = null;
  if (navigator.storage?.estimate) {
    try {
      const { quota = 0, usage = 0 } = await navigator.storage.estimate();
      storageFreeMB = Math.floor((quota - usage) / (1024 * 1024));
    } catch {
      storageFreeMB = null;
    }
  }

  const tier = hasRealGPU && hasFP16 ? 'A' : hasRealGPU ? 'B' : 'C';
  const estimates = {
    A: { label: 'Graphics Acceleration Active (Fast)', styleSec: '2–6s', vlmSec: '2–8s', warning: null },
    B: { label: 'Basic Graphics Acceleration', styleSec: '4–12s', vlmSec: '5–15s', warning: null },
    C: {
      label: 'Standard CPU Mode',
      styleSec: '1–3 min (Diffusion)',
      vlmSec: '20–60s',
      warning:
        'Standard CPU Mode detected. The strongest CPU-compatible models are selected by default; greyed-out models require graphics hardware (GPU).',
    },
  }[tier];

  const recommended = {
    vlmId: chromeNanoAvailable
      ? 'chrome_nano'
      : tier === 'A' && maxBufferMB >= 1024
        ? 'qwen3_2b'
        : 'smolvlm_500m',
    imageId: hasServerImageModel || mbHfReady ? 'diff_magicbrush_int8' : 'diff_lcm_starter_img2img',
  };

  return {
    tier,
    hasRealGPU,
    hasFP16,
    maxBufferMB,
    chromeNanoAvailable,
    hasServerImageModel,
    serverModelName,
    mbHfReady,
    ramGB,
    wasmThreads,
    storageFreeMB,
    estimates,
    recommended,
  };
}
