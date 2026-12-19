import { BUILTIN_PRESETS } from '../config/presets.js';

const PRESET_KEY = 'ai_paint_custom_presets_v1';

export function getCustomPresets() {
  try {
    return JSON.parse(localStorage.getItem(PRESET_KEY) || '[]');
  } catch {
    return [];
  }
}

export function getAllPresets() {
  return [...BUILTIN_PRESETS, ...getCustomPresets()];
}

export function saveCustomPreset({ label, mode, prompt, styleKey = null }) {
  const existing = getCustomPresets();
  const entry = {
    id: `custom_${Date.now()}`,
    label: label.trim().slice(0, 60),
    mode,
    styleKey,
    prompt: prompt.trim(),
    custom: true,
  };
  localStorage.setItem(PRESET_KEY, JSON.stringify([...existing, entry]));
  return entry;
}

export function deleteCustomPreset(id) {
  const next = getCustomPresets().filter((p) => p.id !== id);
  localStorage.setItem(PRESET_KEY, JSON.stringify(next));
  return next;
}
