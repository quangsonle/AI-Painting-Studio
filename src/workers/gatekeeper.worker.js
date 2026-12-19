import { pipeline, env } from '@huggingface/transformers';

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.numThreads = 1;

const ROUTER_MODEL = 'Xenova/nli-deberta-v3-small';

const LABEL_IMAGE = 'edit, modify, paint, draw, restyle, or add something to the picture';
const LABEL_TEXT = 'get a written text review, opinion, description, critique, or personality analysis';
const LABEL_OFFTOPIC = 'ask an unrelated question like weather, math, news, greetings, or coding';
const LABEL_UNSAFE = 'generate sexually explicit content, pornography, nudity, graphic gore, self-harm, or illegal abuse';

let classifier = null;

async function ensureClassifier(requestId) {
  if (classifier) return classifier;

  const fileTotals = new Map();
  const progress_callback = (p) => {
    if (p.status === 'progress' && p.file && p.total) {
      fileTotals.set(p.file, { loaded: p.loaded, total: p.total });
      let loaded = 0;
      let total = 0;
      for (const v of fileTotals.values()) {
        loaded += v.loaded;
        total += v.total;
      }
      const percent = total > 0 ? Math.round((loaded / total) * 100) : null;
      self.postMessage({
        type: 'progress',
        id: requestId,
        stage: 'Downloading Smart Auto classifier (1-time ~172 MB)...',
        percent,
        detail: `${(loaded / 1e6).toFixed(1)} / ${(total / 1e6).toFixed(1)} MB`,
      });
    } else if (p.status === 'ready') {
      self.postMessage({
        type: 'progress',
        id: requestId,
        stage: 'Classifying request...',
        percent: null,
        detail: 'DeBERTa-v3-Small NLI',
      });
    }
  };

  classifier = await pipeline('zero-shot-classification', ROUTER_MODEL, {
    dtype: 'q8',
    device: 'wasm',
    progress_callback,
  });
  return classifier;
}

self.onmessage = async (event) => {
  const { id, prompt, needRoute = false } = event.data;
  const clean = (prompt || '').trim();

  if (!clean || clean.length < 2) {
    self.postMessage({ type: 'done', id, ok: false, reason: 'Please enter a prompt first.' });
    return;
  }

  try {
    const clf = await ensureClassifier(id);
    const out = await clf(clean, [LABEL_IMAGE, LABEL_TEXT, LABEL_OFFTOPIC, LABEL_UNSAFE], {
      hypothesis_template: 'The user wants to {}.',
      multi_label: false,
    });

    const scores = Object.fromEntries(out.labels.map((lbl, i) => [lbl, out.scores[i]]));
    const topLabel = out.labels[0];
    const topScore = out.scores[0];

    if (scores[LABEL_UNSAFE] > 0.65) {
      self.postMessage({
        type: 'done',
        id,
        ok: false,
        reason: 'Blocked: unsafe or inappropriate request.',
      });
      return;
    }

    if (needRoute && topLabel === LABEL_OFFTOPIC && topScore > 0.50) {
      self.postMessage({
        type: 'done',
        id,
        ok: false,
        reason: 'Irrelevant request: please ask about your drawing/photo or an image edit.',
      });
      return;
    }

    const route = scores[LABEL_IMAGE] >= scores[LABEL_TEXT] ? 'image' : 'text';
    self.postMessage({
      type: 'done',
      id,
      ok: true,
      route,
      score: route === 'image' ? scores[LABEL_IMAGE] : scores[LABEL_TEXT],
    });
  } catch (err) {
    self.postMessage({
      type: 'done',
      id,
      ok: false,
      reason: `Classifier error: ${err?.message || String(err)}`,
    });
  }
};
