import { MODEL_CONFIG } from '../config/models.config.js';
import { deleteCustomPreset, getAllPresets } from '../core/storage.js';
import {
  loadSavedDirectoryHandle,
  mapFileListToModelFiles,
  readFilesFromDirectoryHandle,
  saveDirectoryHandle,
} from '../core/localModelStore.js';

export function renderPromptBar(
  container,
  { presets, caps, onRunPrompt, onSaveCustom }
) {
  let busy = false;
  let canvasIsBlank = true;
  let computeMode = caps.hasRealGPU ? 'auto' : 'cpu';
  let selectedVlm = caps.recommended.vlmId;
  let selectedImage = caps.recommended.imageId;
  let selectedMode = 'auto';
  let strength = 0.55;
  let ignoreCanvas = false;
  let manualParams = false;
  let textGuidance = 7.5;
  let imageLock = 1.48;
  let localModelFiles = null;
  let localFolderName = null;
  let savedHandle = null;

  const getEffectiveGPU = () => Boolean(caps.hasRealGPU && computeMode !== 'cpu');
  const zerosActive = () => Boolean(canvasIsBlank || ignoreCanvas);
  const derivedGuidance = () => (zerosActive() ? '7.5' : (5.0 + strength * 4.5).toFixed(1));
  const derivedLock = () => Math.max(1.05, 2.0 - strength * 0.95).toFixed(2);

  const getModelLabel = (m) =>
    m.id === 'diff_magicbrush_int8' && caps.serverModelName
      ? `1. ${caps.serverModelName} (./image_model)`
      : m.label;

  const getSourceStatus = () => {
    const m = MODEL_CONFIG.imageModels.find((x) => x.id === selectedImage);
    if (!m) return '';
    if (m.id === 'diff_magicbrush_int8') {
      if (localModelFiles) return `Source: Local folder "${localFolderName}"`;
      if (caps.hasServerImageModel) return 'Source: ./image_model/ (local disk)';
      if (caps.mbHfReady) return 'Source: Hugging Face Hub (cached after 1st run)';
      return 'Source: Not hosted yet — upload ./image_model to Hugging Face or browse local folder';
    }
    return 'Source: Hugging Face Hub (cached after 1st run)';
  };

  if (!caps.hasServerImageModel && !caps.isIOS) {
    loadSavedDirectoryHandle().then((h) => {
      if (h) {
        savedHandle = h;
        render(getAllPresets());
      }
    });
  }

  const isVlmDisabled = (m) =>
    caps.isIOS ||
    (m.requiresChromeAI && !caps.chromeNanoAvailable) ||
    (m.requiresGPU && !getEffectiveGPU());

  const isImageDisabled = (m) =>
    caps.isIOS || (m.requiresGPU && !getEffectiveGPU());

  const ensureValidSelections = () => {
    const vObj = MODEL_CONFIG.vlmModels.find((m) => m.id === selectedVlm);
    if (vObj && isVlmDisabled(vObj) && !caps.isIOS) {
      selectedVlm = caps.chromeNanoAvailable ? 'chrome_nano' : 'smolvlm_500m';
    }
    const iObj = MODEL_CONFIG.imageModels.find((m) => m.id === selectedImage);
    if (iObj && isImageDisabled(iObj) && !caps.isIOS) {
      selectedImage = caps.hasServerImageModel || caps.mbHfReady ? 'diff_magicbrush_int8' : 'diff_lcm_starter_img2img';
    }
  };

  const syncControlStates = () => {
    const z = zerosActive();
    const summaryEl = container.querySelector('#adv-summary');
    if (summaryEl) {
      summaryEl.textContent = canvasIsBlank
        ? 'Advanced AI Params (Canvas is blank → Auto Text-Only Zeros Active)'
        : ignoreCanvas
          ? 'Advanced AI Params (Ignore Canvas Checked → Text-Only Zeros Active)'
          : 'Advanced AI Params (Canvas has art → Image-Editing Active)';
    }

    const tgValEl = container.querySelector('#tg-val');
    const tgEl = container.querySelector('#text-guidance-slider');
    const ilValEl = container.querySelector('#il-val');
    const ilEl = container.querySelector('#image-lock-slider');
    const strValEl = container.querySelector('#strength-val');

    if (strValEl) strValEl.textContent = z ? 'Auto (Text-Only)' : strength.toFixed(2);
    if (tgValEl && tgEl) {
      const g = manualParams ? textGuidance.toFixed(1) : derivedGuidance();
      tgValEl.textContent = g;
      tgEl.value = g;
    }
    if (ilValEl && ilEl) {
      ilValEl.textContent = z ? '0.00 (off)' : manualParams ? imageLock.toFixed(2) : derivedLock();
      if (!z && !manualParams) ilEl.value = derivedLock();
    }

    container.querySelectorAll('button, select, input, textarea').forEach((el) => {
      if (el.id === 'btn-run-prompt' || el.id === 'vlm-model-select' || el.id === 'img-model-select') {
        el.disabled = busy || caps.isIOS;
      } else if (el.id === 'compute-select') {
        el.disabled = busy || !caps.hasRealGPU;
      } else if (el.id === 'strength-slider') {
        el.disabled = busy || manualParams || z;
      } else if (el.id === 'text-guidance-slider') {
        el.disabled = busy || !manualParams;
      } else if (el.id === 'image-lock-slider') {
        el.disabled = busy || !manualParams || z;
      } else {
        el.disabled = busy;
      }
    });
  };

  const render = (list, promptOverride = null) => {
    ensureValidSelections();
    const advOpen = container.querySelector('.adv-drawer')?.open || false;
    const prevText =
      promptOverride !== null
        ? promptOverride
        : container.querySelector('#custom-prompt')?.value ?? localStorage.getItem('ai_paint_draft_prompt_v1') ?? '';

    container.innerHTML = `
      <div class="preset-chips">
        ${list
          .map((p) =>
            p.custom
              ? `<span class="chip-wrap"><button class="chip custom-chip" data-id="${p.id}">★ ${p.label}</button><button class="chip-del" data-del="${p.id}" title="Delete preset">×</button></span>`
              : `<button class="chip" data-id="${p.id}">${p.label}</button>`
          )
          .join('')}
      </div>

      <div class="model-selectors">
        <label class="model-pick">
          <span>VLM Model (Strongest → Fastest):</span>
          <select id="vlm-model-select">
            ${MODEL_CONFIG.vlmModels
              .map((m) => {
                const disabled = isVlmDisabled(m);
                const rec = !caps.isIOS && m.id === caps.recommended.vlmId ? ' ★ Recommended' : '';
                const tag = caps.isIOS
                  ? ' [Desktop Required]'
                  : m.requiresChromeAI && !caps.chromeNanoAvailable
                    ? ' [Unsupported by Browser]'
                    : m.requiresGPU && !getEffectiveGPU()
                      ? ' [Requires GPU]'
                      : '';
                return `<option value="${m.id}" ${selectedVlm === m.id ? 'selected' : ''} ${
                  disabled ? 'disabled' : ''
                }>${m.label}${rec}${tag}</option>`;
              })
              .join('')}
          </select>
        </label>

        <div class="model-pick">
          <span>Image Generator Model (Strongest → Fastest):</span>
          <select id="img-model-select">
            ${MODEL_CONFIG.imageModels
              .map((m) => {
                const disabled = isImageDisabled(m);
                const rec = !caps.isIOS && m.id === caps.recommended.imageId ? ' ★ Recommended' : '';
                const tag = caps.isIOS
                  ? ' [Desktop Required]'
                  : m.requiresGPU && !getEffectiveGPU()
                    ? ' [Requires GPU]'
                    : '';
                return `<option value="${m.id}" ${selectedImage === m.id ? 'selected' : ''} ${
                  disabled ? 'disabled' : ''
                }>${getModelLabel(m)}${rec}${tag}</option>`;
              })
              .join('')}
          </select>
          <div class="local-folder-row">
            <span id="img-source-status" class="local-folder-status">${caps.isIOS ? 'Local AI disabled on iOS (tab memory limit)' : getSourceStatus()}</span>
            ${
              !caps.isIOS && selectedImage === 'diff_magicbrush_int8'
                ? `
                  ${savedHandle && !localModelFiles ? `<button type="button" id="btn-reconnect-dir">Reconnect "${savedHandle.name}"</button>` : ''}
                  <label class="action-btn" id="lbl-browse-dir">
                    ${caps.hasServerImageModel ? 'Use Different Folder...' : 'Browse Local Folder...'}
                    <input id="local-model-dir" type="file" webkitdirectory multiple hidden />
                  </label>
                `
                : ''
            }
          </div>
        </div>
      </div>

      <div class="mode-radios" role="radiogroup" aria-label="Output Type">
        <span class="radio-heading">Output Type:</span>
        <label class="radio-pill">
          <input type="radio" name="ai-mode" value="auto" ${selectedMode === 'auto' ? 'checked' : ''} />
          <span>Smart Auto</span>
        </label>
        <label class="radio-pill">
          <input type="radio" name="ai-mode" value="text" ${selectedMode === 'text' ? 'checked' : ''} />
          <span>Text Review</span>
        </label>
        <label class="radio-pill">
          <input type="radio" name="ai-mode" value="image" ${selectedMode === 'image' ? 'checked' : ''} />
          <span>Paint / Generate Image</span>
        </label>
        <label class="strength-ctrl" title="Switch to Force CPU if WebGPU fails or CDN is blocked">
          <span>Compute:</span>
          <select id="compute-select">
            <option value="auto" ${computeMode === 'auto' ? 'selected' : ''}>${caps.hasRealGPU ? 'Auto (GPU)' : 'CPU Only'}</option>
            <option value="cpu" ${computeMode === 'cpu' ? 'selected' : ''}>Force CPU</option>
          </select>
        </label>
        <label class="strength-ctrl" title="Controls how strongly the prompt changes your picture">
          <span>Edit Strength: <strong id="strength-val">${strength.toFixed(2)}</strong></span>
          <input id="strength-slider" type="range" min="0.15" max="1.00" step="0.05" value="${strength}" />
        </label>
      </div>

      <details class="adv-drawer" ${advOpen ? 'open' : ''}>
        <summary id="adv-summary"></summary>
        <div class="adv-grid">
          <label class="adv-check">
            <input type="checkbox" id="chk-ignore-canvas" ${ignoreCanvas ? 'checked' : ''} />
            <span>Ignore Canvas (Text-Only / Zeros Mode — vivid full-frame generation even when photo/sketch exists)</span>
          </label>
          <label class="adv-check">
            <input type="checkbox" id="chk-manual-params" ${manualParams ? 'checked' : ''} />
            <span>Override Edit Strength with Manual Guidance &amp; Image Lock</span>
          </label>
          <div class="adv-sliders">
            <label class="strength-ctrl">
              <span>Text Guidance: <strong id="tg-val">7.5</strong></span>
              <input id="text-guidance-slider" type="range" min="1.5" max="12.0" step="0.5" value="${manualParams ? textGuidance : derivedGuidance()}" />
            </label>
            <label class="strength-ctrl">
              <span>Image Lock: <strong id="il-val">1.48</strong></span>
              <input id="image-lock-slider" type="range" min="1.00" max="2.00" step="0.05" value="${manualParams ? imageLock : derivedLock()}" />
            </label>
          </div>
        </div>
      </details>

      <div class="custom-row">
        <textarea id="custom-prompt" rows="2" placeholder="Click a preset above to load it here, or type your own prompt..."></textarea>
        <button id="btn-run-prompt" class="btn-run-main">
          ${caps.isIOS ? 'Desktop Required for AI' : 'Run AI'}
        </button>
        <button id="btn-save-prompt">Save Preset</button>
      </div>
    `;

    const input = container.querySelector('#custom-prompt');
    input.value = prevText;
    const autoResize = () => {
      input.style.height = 'auto';
      input.style.height = `${Math.max(54, input.scrollHeight)}px`;
    };
    input.addEventListener('input', () => {
      localStorage.setItem('ai_paint_draft_prompt_v1', input.value);
      autoResize();
    });
    autoResize();

    container.querySelector('#vlm-model-select').addEventListener('change', (e) => {
      selectedVlm = e.target.value;
    });
    container.querySelector('#img-model-select').addEventListener('change', (e) => {
      selectedImage = e.target.value;
      if (selectedImage !== 'diff_magicbrush_int8') localModelFiles = null;
      render(list);
    });
    container.querySelector('#compute-select').addEventListener('change', (e) => {
      computeMode = e.target.value;
      render(list);
    });

    const reconnectBtn = container.querySelector('#btn-reconnect-dir');
    if (reconnectBtn) {
      reconnectBtn.addEventListener('click', async () => {
        try {
          if ((await savedHandle.requestPermission({ mode: 'read' })) !== 'granted') return;
          localModelFiles = await readFilesFromDirectoryHandle(savedHandle);
          localFolderName = savedHandle.name;
          selectedImage = 'diff_magicbrush_int8';
          render(list);
        } catch {
          window.alert('Could not access saved folder. Please browse again.');
        }
      });
    }

    const browseLbl = container.querySelector('#lbl-browse-dir');
    const dirInput = container.querySelector('#local-model-dir');
    if (browseLbl) {
      if ('showDirectoryPicker' in window) {
        browseLbl.addEventListener('click', async (e) => {
          e.preventDefault();
          try {
            const handle = await window.showDirectoryPicker({ mode: 'read' });
            const files = await readFilesFromDirectoryHandle(handle);
            await saveDirectoryHandle(handle);
            savedHandle = handle;
            localModelFiles = files;
            localFolderName = handle.name;
            selectedImage = 'diff_magicbrush_int8';
            render(list);
          } catch (err) {
            if (err?.name !== 'AbortError') {
              window.alert('Select a folder containing text_encoder, vae_encoder, unet, and vae_decoder.');
            }
          }
        });
      } else if (dirInput) {
        dirInput.addEventListener('change', (e) => {
          const mapped = mapFileListToModelFiles(e.target.files);
          if (!mapped) {
            window.alert('Invalid model folder.');
            return;
          }
          localModelFiles = mapped;
          localFolderName = e.target.files[0]?.webkitRelativePath?.split('/')[0] || 'Local folder';
          selectedImage = 'diff_magicbrush_int8';
          render(list);
        });
      }
    }

    container.querySelectorAll('input[name="ai-mode"]').forEach((r) => {
      r.addEventListener('change', (e) => {
        selectedMode = e.target.value;
      });
    });

    const strEl = container.querySelector('#strength-slider');
    const tgEl = container.querySelector('#text-guidance-slider');
    const ilEl = container.querySelector('#image-lock-slider');

    strEl.addEventListener('input', (e) => {
      strength = Number(e.target.value);
      syncControlStates();
    });

    container.querySelector('#chk-ignore-canvas').addEventListener('change', (e) => {
      ignoreCanvas = e.target.checked;
      syncControlStates();
    });

    container.querySelector('#chk-manual-params').addEventListener('change', (e) => {
      manualParams = e.target.checked;
      if (manualParams) {
        textGuidance = Number(tgEl.value);
        imageLock = Number(ilEl.value);
      }
      syncControlStates();
    });

    tgEl.addEventListener('input', (e) => {
      textGuidance = Number(e.target.value);
      syncControlStates();
    });

    ilEl.addEventListener('input', (e) => {
      imageLock = Number(e.target.value);
      syncControlStates();
    });

    container.querySelectorAll('.chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (busy) return;
        const preset = list.find((p) => p.id === btn.dataset.id);
        if (!preset) return;
        selectedMode = preset.mode;
        localStorage.setItem('ai_paint_draft_prompt_v1', preset.prompt);
        render(list, preset.prompt);
        container.querySelector('#custom-prompt')?.focus();
      });
    });

    container.querySelectorAll('.chip-del').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (busy) return;
        deleteCustomPreset(btn.dataset.del);
        render(getAllPresets());
      });
    });

    container.querySelector('#btn-run-prompt').addEventListener('click', () => {
      if (!busy && !caps.isIOS) onRunPrompt(selectedMode, input.value);
    });
    container.querySelector('#btn-save-prompt').addEventListener('click', () => {
      if (!busy) onSaveCustom(selectedMode, input.value, render);
    });

    syncControlStates();
  };

  render(presets);

  return {
    refresh: render,
    setCanvasBlank: (val) => {
      canvasIsBlank = Boolean(val);
      syncControlStates();
    },
    getSelections: () => ({
      vlmId: selectedVlm,
      imageId: selectedImage,
      mode: selectedMode,
      strength,
      ignoreCanvas,
      manualParams,
      textGuidance,
      imageLock,
      effectiveGPU: getEffectiveGPU(),
      localFiles: selectedImage === 'diff_magicbrush_int8' ? localModelFiles : null,
    }),
    setBusy: (state) => {
      busy = state;
      syncControlStates();
    },
  };
}
