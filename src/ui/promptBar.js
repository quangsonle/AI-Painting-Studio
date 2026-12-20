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
  let selectedVlm = caps.recommended.vlmId;
  let selectedImage = caps.recommended.imageId;
  let selectedMode = 'auto';
  let strength = 0.55;
  let localModelFiles = null;
  let localFolderName = null;
  let savedHandle = null;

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

  if (!caps.hasServerImageModel) {
    loadSavedDirectoryHandle().then((h) => {
      if (h) {
        savedHandle = h;
        render(getAllPresets());
      }
    });
  }

  const isVlmDisabled = (m) =>
    (m.requiresChromeAI && !caps.chromeNanoAvailable) || (m.requiresGPU && !caps.hasRealGPU);
  const isImageDisabled = (m) => (m.requiresGPU && !caps.hasRealGPU) || (caps.isIOS && m.sizeMB > 550);

  const render = (list, promptOverride = null) => {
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
                const rec = m.id === caps.recommended.vlmId ? ' ★ Recommended' : '';
                const tag = m.requiresChromeAI && !caps.chromeNanoAvailable
                  ? ' [Unsupported by Browser]'
                  : m.requiresGPU && !caps.hasRealGPU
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
                const rec = m.id === caps.recommended.imageId ? ' ★ Recommended' : '';
                const tag = m.requiresGPU && !caps.hasRealGPU ? ' [Requires GPU]' : caps.isIOS && m.sizeMB > 550 ? ' [Exceeds iOS Tab RAM]' : '';
                return `<option value="${m.id}" ${selectedImage === m.id ? 'selected' : ''} ${
                  disabled ? 'disabled' : ''
                }>${getModelLabel(m)}${rec}${tag}</option>`;
              })
              .join('')}
          </select>
          <div class="local-folder-row">
            <span id="img-source-status" class="local-folder-status">${getSourceStatus()}</span>
            ${
              selectedImage === 'diff_magicbrush_int8'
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
        <label class="strength-ctrl" title="Controls how strongly the prompt changes your picture">
          <span>Edit Strength: <strong id="strength-val">${strength.toFixed(2)}</strong></span>
          <input id="strength-slider" type="range" min="0.15" max="1.00" step="0.05" value="${strength}" />
        </label>
      </div>

      <div class="custom-row">
        <textarea id="custom-prompt" rows="2" placeholder="Click a preset above to load it here, or type your own prompt..."></textarea>
        <button id="btn-run-prompt" class="btn-run-main">Run AI</button>
        <button id="btn-save-prompt">Save Preset</button>
      </div>
    `;

    const input = container.querySelector('#custom-prompt');
    input.value = prevText;
    const autoResize = () => { input.style.height = 'auto'; input.style.height = `${Math.max(54, input.scrollHeight)}px`; };
    input.addEventListener('input', () => { localStorage.setItem('ai_paint_draft_prompt_v1', input.value); autoResize(); });
    autoResize();

    container.querySelector('#vlm-model-select').addEventListener('change', (e) => {
      selectedVlm = e.target.value;
    });
    container.querySelector('#img-model-select').addEventListener('change', (e) => {
      selectedImage = e.target.value;
      if (selectedImage !== 'diff_magicbrush_int8') {
        localModelFiles = null;
      }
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
    const strVal = container.querySelector('#strength-val');
    strEl.addEventListener('input', (e) => {
      strength = Number(e.target.value);
      strVal.textContent = strength.toFixed(2);
    });

    // Load preset into textarea ONLY — do NOT auto-run
    container.querySelectorAll('.chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (busy) return;
        const preset = list.find((p) => p.id === btn.dataset.id);
        if (!preset) return;
        selectedMode = preset.mode;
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
      if (!busy) onRunPrompt(selectedMode, input.value);
    });
    container.querySelector('#btn-save-prompt').addEventListener('click', () => {
      if (!busy) onSaveCustom(selectedMode, input.value, render);
    });
  };

  render(presets);

  return {
    refresh: render,
    getSelections: () => ({
      vlmId: selectedVlm,
      imageId: selectedImage,
      mode: selectedMode,
      strength,
      localFiles: selectedImage === 'diff_magicbrush_int8' ? localModelFiles : null,
    }),
    setBusy: (state) => {
      busy = state;
      container.querySelectorAll('button, select, input, textarea').forEach((el) => {
        el.disabled = state;
      });
    },
  };
}
