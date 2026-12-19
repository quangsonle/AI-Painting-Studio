import { MODEL_CONFIG } from '../config/models.config.js';
import { acquireModelSlot } from '../core/workerManager.js';
import { tryChromeVlm } from './chromeAiClient.js';

let worker = new Worker(new URL('../workers/vlm.worker.js', import.meta.url), { type: 'module' });
let currentRun = null;

function disposeVlm() {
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

export function cancelVlm() {
  if (!currentRun) return;
  worker.postMessage({ type: 'cancel', id: currentRun.id });
  worker.terminate();
  worker = new Worker(new URL('../workers/vlm.worker.js', import.meta.url), { type: 'module' });
  const rej = currentRun.resolve;
  currentRun = null;
  rej({ ok: false, cancelled: true, error: 'Cancelled by user.' });
}

export async function runVlmReview({
  prompt,
  rawPrompt = false,
  routerMode = false,
  imageData,
  canvas,
  vlmId,
  hasRealGPU,
  hasFP16,
  onProgress,
  onToken,
}) {
  const modelMeta = MODEL_CONFIG.vlmModels.find((m) => m.id === vlmId) || MODEL_CONFIG.vlmModels[4];

  if (modelMeta.requiresChromeAI && canvas) {
    const chromeOut = await tryChromeVlm({ prompt, canvas, onProgress, onToken });
    if (chromeOut?.ok) return chromeOut;
    return {
      ok: false,
      error: 'Chrome Built-in Gemini Nano is unavailable here. Pick another VLM model from the dropdown.',
    };
  }

  await acquireModelSlot(disposeVlm);

  return new Promise((resolve) => {
    const id = crypto.randomUUID();
    currentRun = { id, resolve };

    const onMsg = (e) => {
      if (e.data.id !== id) return;
      if (e.data.type === 'progress') {
        onProgress?.(e.data);
      } else if (e.data.type === 'token') {
        onToken?.(e.data);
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
      rawPrompt,
      routerMode,
      imageData,
      hfId: modelMeta.hfId,
      useWebGPU: hasRealGPU,
      hasFP16,
    });
  });
}
