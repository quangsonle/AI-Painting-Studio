import './styles/base.css';
import './styles/canvas.css';
import './styles/panels.css';

import { MODEL_CONFIG } from './config/models.config.js';
import { detectCapabilities } from './core/capability.js';
import { getAllPresets, saveCustomPreset } from './core/storage.js';
import { initCanvasEngine } from './canvas/canvasEngine.js';
import { cropImageData } from './canvas/imageUtils.js';
import { checkPromptAndImage, cancelGatekeeper, releaseGatekeeper } from './ai/gatekeeperClient.js';
import { runVlmReview, cancelVlm } from './ai/vlmClient.js';
import { runDiffusionPaint, cancelDiffusion } from './ai/diffusionClient.js';
import { renderToolbar } from './ui/toolbar.js';
import { renderPromptBar } from './ui/promptBar.js';
import { renderStatusPanel } from './ui/statusPanel.js';
import { renderProgressBar } from './ui/progressBar.js';
import { renderResultView } from './ui/resultView.js';

async function confirmLargeDownloadIfUncached(modelMeta, { isLocal } = {}) {
  if (!modelMeta || isLocal || modelMeta.sizeMB < 200) return true;
  if (modelMeta.kind === 'diffusion') {
    const cache = await caches.open('ai-paint-diffusion-v1');
    const key = modelMeta.unet || (modelMeta.hfBaseUrl && `${modelMeta.hfBaseUrl}/${modelMeta.files?.unet}`);
    if (key && (await cache.match(key))) return true;
  }
  return window.confirm(
    `${modelMeta.label} requires a one-time ~${modelMeta.sizeMB} MB browser download (cached afterward). Continue?`
  );
}

async function bootstrap() {
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
  }

  const caps = await detectCapabilities();
  renderStatusPanel(document.getElementById('status-panel'), caps);

  const engine = initCanvasEngine(
    document.getElementById('bg-canvas'),
    document.getElementById('draw-canvas'),
    (isBlank) => promptBarApi?.setCanvasBlank(isBlank)
  );
  renderToolbar(document.getElementById('toolbar'), engine);

  const results = renderResultView(document.getElementById('result-view'));
  let promptBarApi = null;
  let activeMode = null;

  const progress = renderProgressBar(document.getElementById('progress-panel'), {
    onCancel: () => {
      if (activeMode === 'gatekeeper') cancelGatekeeper();
      if (activeMode === 'vlm') cancelVlm();
      if (activeMode === 'diffusion') cancelDiffusion();
    },
  });

  async function runTextVlm(promptText, snap) {
    const { vlmId, effectiveGPU } = promptBarApi.getSelections();
    const vlmMeta = MODEL_CONFIG.vlmModels.find((m) => m.id === vlmId);
    if (!(await confirmLargeDownloadIfUncached(vlmMeta))) return;

    activeMode = 'vlm';
    let streamPre = null;
    const out = await runVlmReview({
      prompt: promptText,
      imageData: snap.cleanImageData,
      canvas: snap.cleanCanvas,
      vlmId,
      hasRealGPU: effectiveGPU,
      hasFP16: caps.hasFP16,
      onProgress: (p) => progress.update(p),
      onToken: (t) => {
        progress.update({ stage: t.stage, percent: null, detail: 'Writing response...' });
        if (!streamPre) streamPre = results.showMessage(t.text, false, snap.cleanDataUrl);
        else streamPre.textContent = t.text;
      },
    });
    progress.stop();
    if (!out.ok) results.showMessage(out.error || 'Review failed.', true);
    else results.showMessage(out.text, false, snap.cleanDataUrl);
  }

  async function runImageGenerator(promptText, snap) {
    const {
      vlmId,
      imageId,
      strength,
      ignoreCanvas,
      manualParams,
      textGuidance,
      imageLock,
      effectiveGPU,
      localFiles,
    } = promptBarApi.getSelections();

    const imgMeta = MODEL_CONFIG.imageModels.find((m) => m.id === imageId) || MODEL_CONFIG.imageModels[2];
    const isLocalDisk = Boolean(localFiles) || (imgMeta.id === 'diff_magicbrush_int8' && caps.hasServerImageModel);

    if (!(await confirmLargeDownloadIfUncached(imgMeta, { isLocal: isLocalDisk }))) return;

    const effectiveBlank = Boolean(snap.isBlank || ignoreCanvas);

    if (
      imgMeta.sampler === 'ip2p_euler' ||
      effectiveBlank ||
      (imgMeta.supportsImg2Img && strength < 1.0)
    ) {
      activeMode = 'diffusion';
      progress.start(`Painting with ${imgMeta.label}...`);
      const diffOut = await runDiffusionPaint({
        diffusionId: imgMeta.id,
        prompt: promptText,
        imageData: effectiveBlank ? null : snap.aiImageData,
        strength: effectiveBlank ? 1.0 : strength,
        isBlank: snap.isBlank,
        ignoreCanvas,
        manualParams,
        textGuidance,
        imageLock,
        localFiles,
        hasServerImageModel: caps.hasServerImageModel,
        hasRealGPU: effectiveGPU,
        onProgress: (p) => progress.update(p),
      });
      progress.stop();
      if (!diffOut.ok) results.showMessage(diffOut.error || 'Image generation failed.', true);
      else {
        const finalAfter = effectiveBlank
          ? diffOut.imageData
          : cropImageData(diffOut.imageData, snap.cropRect);
        results.showStyledImage({
          beforeImageData: snap.cleanImageData,
          afterImageData: finalAfter,
          note: diffOut.note,
          styleKey: imgMeta.id,
        });
      }
      return;
    }

    activeMode = 'vlm';
    progress.start('Step 1/2: Reading your drawing/photo...');
    const vlmMeta = MODEL_CONFIG.vlmModels.find((m) => m.id === vlmId);
    const safeVlmId =
      vlmMeta?.requiresChromeAI && !caps.chromeNanoAvailable ? caps.recommended.vlmId : vlmId;

    const capOut = await runVlmReview({
      prompt: 'In plain English, describe ONLY the main subject and scenery in this picture in 12 words or less.',
      rawPrompt: true,
      imageData: snap.cleanImageData,
      canvas: snap.cleanCanvas,
      vlmId: safeVlmId,
      hasRealGPU: effectiveGPU,
      hasFP16: caps.hasFP16,
      onProgress: (p) => progress.update(p),
    });

    if (!capOut.ok) {
      progress.stop();
      results.showMessage(`Step 1 failed: ${capOut.error}`, true);
      return;
    }

    const subject = capOut.text.replace(/\n+/g, ' ').trim();
    activeMode = 'diffusion';
    progress.start(`Step 2/2: Painting "${subject}"...`);

    const diffOut = await runDiffusionPaint({
      diffusionId: imgMeta.id,
      prompt: `${promptText}, ${subject}, detailed artwork`,
      manualParams,
      textGuidance,
      hasServerImageModel: caps.hasServerImageModel,
      hasRealGPU: effectiveGPU,
      onProgress: (p) => progress.update(p),
    });
    progress.stop();
    if (!diffOut.ok) results.showMessage(diffOut.error || 'Image generation failed.', true);
    else {
      results.showStyledImage({
        beforeImageData: snap.cleanImageData,
        afterImageData: diffOut.imageData,
        note: `${diffOut.note} (Subject: "${subject}")`,
        styleKey: imgMeta.id,
      });
    }
  }

  async function handleAction(mode, promptText) {
    if (caps.isIOS) {
      results.showMessage(
        'Local AI models exceed iOS browser tab memory limits (~1.5–2 GB), causing iOS to reload the tab. Please open this link on a desktop browser (Chrome, Edge, or Firefox).',
        true
      );
      return;
    }

    promptBarApi.setBusy(true);
    activeMode = 'gatekeeper';
    progress.start(mode === 'auto' ? 'Smart Auto classifying request...' : 'Checking safety...');
    try {
      const snap = engine.exportFlattened(512);
      const gate = await checkPromptAndImage(promptText, snap.cleanImageData, {
        needRoute: mode === 'auto',
        onProgress: (p) => progress.update(p),
      });
      releaseGatekeeper();

      if (!gate.ok) {
        progress.stop();
        results.showMessage(gate.reason, true);
        return;
      }

      const resolvedMode = mode === 'auto' ? gate.route : mode;
      if (mode === 'auto') {
        const pct = Math.round((gate.score || 0) * 100);
        progress.update({
          stage: `Smart Auto → ${resolvedMode === 'image' ? 'Paint / Generate Image' : 'Text Review'} (${pct}%)`,
          percent: null,
          detail: '',
        });
      }

      if (resolvedMode === 'image') await runImageGenerator(promptText, snap);
      else await runTextVlm(promptText, snap);
    } finally {
      releaseGatekeeper();
      activeMode = null;
      progress.stop();
      promptBarApi.setBusy(false);
    }
  }

  promptBarApi = renderPromptBar(document.getElementById('prompt-bar'), {
    presets: getAllPresets(),
    caps,
    onRunPrompt: (mode, text) => handleAction(mode, text),
    onSaveCustom: async (mode, text, refreshFn) => {
      if (caps.isIOS) {
        const label = window.prompt('Name this preset button:', text.trim());
        if (!label) return;
        saveCustomPreset({ label, mode: mode === 'auto' ? 'text' : mode, prompt: text });
        refreshFn(getAllPresets());
        return;
      }
      activeMode = 'gatekeeper';
      progress.start('Checking preset...');
      try {
        const gate = await checkPromptAndImage(text, null, {
          needRoute: mode === 'auto',
          onProgress: (p) => progress.update(p),
        });
        if (!gate.ok) {
          results.showMessage(gate.reason, true);
          return;
        }
        const saveMode = mode === 'auto' ? gate.route : mode;
        const label = window.prompt('Name this preset button:', text.trim());
        if (!label) return;
        saveCustomPreset({ label, mode: saveMode, prompt: text });
        refreshFn(getAllPresets());
      } finally {
        releaseGatekeeper();
        activeMode = null;
        progress.stop();
      }
    },
  });
  promptBarApi.setCanvasBlank(true);
}

bootstrap();
