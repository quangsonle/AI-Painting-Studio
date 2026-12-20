import { MODEL_CONFIG } from '../config/models.config.js';

export async function detectCapabilities() {
  const ua = navigator.userAgent || '';
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isMobile = isIOS || /Android|Mobi/i.test(ua);

  let adapter = null;
  if (navigator.gpu && !isIOS) {
    try {
      adapter = await navigator.gpu.requestAdapter();
    } catch {
      adapter = null;
    }
  }

  const isFallback = Boolean(adapter?.info?.isFallbackAdapter ?? adapter?.isFallbackAdapter);
  const hasRealGPU = Boolean(adapter && !isFallback && !isIOS);
  const hasFP16 = Boolean(adapter?.features?.has('shader-f16'));
  const maxBufferMB = adapter?.limits?.maxBufferSize
    ? Math.floor(adapter.limits.maxBufferSize / (1024 * 1024))
    : 0;

  let chromeNanoAvailable = false;
  if (!isIOS && typeof globalThis.LanguageModel !== 'undefined') {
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
  const wasmThreads = self.crossOriginIsolated ? Math.min(cores, 6) : 1;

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
  let warning = null;
  if (isIOS) {
    warning =
      'Local AI models exceed iOS browser tab memory limits (~1.5–2 GB), which causes Chrome and Safari on iOS to reload the page. Drawing, uploading, and saving still work here — open on a desktop browser (Chrome, Edge, or Firefox) to run AI.';
  } else if (isMobile) {
    warning =
      'Mobile browser detected: keep this tab active in the foreground and avoid in-app browsers (such as LinkedIn). Desktop is recommended for reliable model loading.';
  } else if (tier === 'C') {
    warning =
      'Standard CPU Mode detected. The strongest CPU-compatible models are selected by default; greyed-out models require graphics hardware (GPU).';
  }

  const estimates = {
    A: { label: 'Graphics Acceleration Active (Fast)', styleSec: '2–6s', vlmSec: '2–8s', warning },
    B: { label: 'Basic Graphics Acceleration', styleSec: '4–12s', vlmSec: '5–15s', warning },
    C: {
      label: isIOS ? 'iOS Browser (AI Disabled — RAM Limit)' : `Standard CPU Mode (${wasmThreads} thread${wasmThreads > 1 ? 's' : ''})`,
      styleSec: isIOS ? 'Desktop required' : '1–3 min (Diffusion)',
      vlmSec: isIOS ? 'Desktop required' : '20–60s',
      warning,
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
    isIOS,
    isMobile,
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
