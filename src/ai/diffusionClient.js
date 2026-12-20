import { MODEL_CONFIG } from '../config/models.config.js';
import { acquireModelSlot } from '../core/workerManager.js';

let worker = new Worker(new URL('../workers/diffusion.worker.js', import.meta.url), { type: 'module' });
let currentRun = null;

function disposeDiffusion() {
  return new Promise((resolve) => {
    const id = crypto.randomUUID();
    const onMsg = (e) => {
      if (e.data.id === id && e.data.type === 'disposed') {
        worker.removeEventListener('message', onMsg);
        resolve();
      }
    };
    worker.addEventListener('message', onMsg);
    worker.postMessage({ type: 'dispose', id });
  });
}

export function cancelDiffusion() {
  if (!currentRun) return;
  worker.terminate();
  worker = new Worker(new URL('../workers/diffusion.worker.js', import.meta.url), { type: 'module' });
  const rej = currentRun.resolve;
  currentRun = null;
  rej({ ok: false, cancelled: true, error: 'Cancelled by user.' });
}

function resolveModelConfig(rawCfg, { hasServerImageModel, localFiles }) {
  if (localFiles && rawCfg.files) {
    return { ...rawCfg, skipCache: true };
  }
  if (rawCfg.files) {
    const baseOrigin = new URL(import.meta.env.BASE_URL, window.location.origin).href;
    const useLocalDir = hasServerImageModel && rawCfg.localBasePath;
    const root = useLocalDir ? `${baseOrigin}${rawCfg.localBasePath}` : rawCfg.hfBaseUrl;
    return {
      ...rawCfg,
      skipCache: Boolean(useLocalDir),
      textEncoder: `${root}/${rawCfg.files.textEncoder}`,
      vaeEncoder: `${root}/${rawCfg.files.vaeEncoder}`,
      unet: `${root}/${rawCfg.files.unet}`,
      unetData: `${root}/${rawCfg.files.unetData}`,
      vaeDecoder: `${root}/${rawCfg.files.vaeDecoder}`,
    };
  }
  return { ...rawCfg, skipCache: false };
}

export async function runDiffusionPaint({
  diffusionId,
  prompt,
  imageData = null,
  strength = 0.55,
  isBlank = false,
  ignoreCanvas = false,
  manualParams = false,
  textGuidance = 7.5,
  imageLock = 1.48,
  localFiles = null,
  hasServerImageModel = false,
  hasRealGPU,
  onProgress,
}) {
  await acquireModelSlot(disposeDiffusion);
  const rawCfg =
    MODEL_CONFIG.imageModels.find((m) => m.id === diffusionId && m.kind === 'diffusion') ||
    MODEL_CONFIG.imageModels.find((m) => m.id === 'diff_lcm_starter_img2img');

  if (
    rawCfg.hfBaseUrl?.includes('YOUR_HF_USERNAME') &&
    !localFiles &&
    !(hasServerImageModel && rawCfg.localBasePath)
  ) {
    return {
      ok: false,
      error:
        'MagicBrush is not yet uploaded to Hugging Face (hfBaseUrl still has YOUR_HF_USERNAME). Upload ./image_model to Hugging Face or pick another model from the dropdown.',
    };
  }

  const cfg = resolveModelConfig(rawCfg, { hasServerImageModel, localFiles });
  const ortWasmPath = new URL(`${import.meta.env.BASE_URL}ort/`, window.location.origin).href;

  return new Promise((resolve) => {
    const id = crypto.randomUUID();
    currentRun = { id, resolve };

    const onMsg = (e) => {
      if (e.data.id !== id) return;
      if (e.data.type === 'progress') {
        onProgress?.(e.data);
      } else if (e.data.type === 'done') {
        worker.removeEventListener('message', onMsg);
        currentRun = null;
        resolve(e.data);
      }
    };

    worker.addEventListener('message', onMsg);
    worker.postMessage({
      type: 'run',
      id,
      prompt,
      imageData,
      strength,
      isBlank,
      ignoreCanvas,
      manualParams,
      textGuidance,
      imageLock,
      cfg,
      localFiles,
      ortWasmPath,
      useWebGPU: hasRealGPU,
    });
  });
}
