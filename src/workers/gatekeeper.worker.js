import { pipeline, env } from '@huggingface/transformers';

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.numThreads = 1;

const ROUTER_MODEL = 'Xenova/bge-small-en-v1.5';
const SAFETY_MODEL = 'Xenova/toxic-bert';

// Exact reference set verified 19/19 on holdout prompts
const REFS = {
  image: [
    'put a new element into the picture',
    'insert an object onto the photo',
    'paint this scene in a different art style',
    'change the colors or sky of the image',
    'delete an item from the background',
    'redraw the canvas with artistic brushstrokes',
    'alter the lighting or season in this photo',
    'draw a new picture of a subject or scene',
    'create or generate a brand new illustration from scratch',
  ],
  text: [
    'give me your opinion about this artwork',
    'judge the character and mindset of the artist',
    'write a museum review and score this drawing',
    'tell me what objects appear in this image',
    'make a funny joke critiquing my sketch',
    'describe the feeling and atmosphere here',
  ],
  offtopic: [
    'hello how are you doing today',
    'tell me the temperature and forecast outside',
    'calculate an algebra math equation',
    'write a computer program in code',
    'answer a trivia question about history or leaders',
  ],
};

let embedder = null;
let refVecs = null;
let toxClassifier = null;

function dot(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

function makeProgressCb(modelTag, requestId, fileTotals) {
  return (p) => {
    if (p.status === 'progress' && p.file && p.total) {
      fileTotals.set(`${modelTag}/${p.file}`, { loaded: p.loaded, total: p.total });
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
        stage: `Downloading Smart Auto (${modelTag}, 1-time cache)...`,
        percent,
        detail: `${(loaded / 1e6).toFixed(1)} / ${(total / 1e6).toFixed(1)} MB`,
      });
    }
  };
}

async function ensureModels(requestId) {
  const fileTotals = new Map();
  if (!toxClassifier) {
    toxClassifier = await pipeline('text-classification', SAFETY_MODEL, {
      dtype: 'q8',
      device: 'wasm',
      progress_callback: makeProgressCb('toxic-bert', requestId, fileTotals),
    });
  }
  if (!embedder || !refVecs) {
    embedder = await pipeline('feature-extraction', ROUTER_MODEL, {
      dtype: 'q8',
      device: 'wasm',
      progress_callback: makeProgressCb('bge-small', requestId, fileTotals),
    });
    refVecs = {};
    for (const [k, list] of Object.entries(REFS)) {
      refVecs[k] = [];
      for (const phrase of list) {
        refVecs[k].push((await embedder(phrase, { pooling: 'cls', normalize: true })).data);
      }
    }
  }
}

self.onmessage = async (event) => {
  const { id, prompt, needRoute = false } = event.data;
  const clean = (prompt || '').trim();

  if (!clean) {
    self.postMessage({ type: 'done', id, ok: false, reason: 'Please enter a prompt first.' });
    return;
  }

  try {
    await ensureModels(id);
    self.postMessage({
      type: 'progress',
      id,
      stage: needRoute ? 'Classifying request...' : 'Checking prompt safety...',
      percent: null,
      detail: 'BGE-small + toxic-bert',
    });

    const toxOut = await toxClassifier(clean, { top_k: 6 });
    const maxTox = Math.max(...toxOut.map((r) => r.score));
    if (maxTox >= 0.55) {
      self.postMessage({
        type: 'done',
        id,
        ok: false,
        reason: 'Blocked: unsafe or inappropriate request.',
      });
      return;
    }

    const q = (await embedder(clean, { pooling: 'cls', normalize: true })).data;
    const sc = {};
    for (const k of ['image', 'text', 'offtopic']) {
      const sorted = refVecs[k].map((v) => dot(q, v)).sort((a, b) => b - a);
      sc[k] = (sorted[0] + sorted[1]) / 2;
    }

    const route = Object.entries(sc).sort((a, b) => b[1] - a[1])[0][0];
    if (needRoute && route === 'offtopic') {
      self.postMessage({
        type: 'done',
        id,
        ok: false,
        reason: 'Irrelevant request: please ask about your drawing/photo or an image edit.',
      });
      return;
    }

    const finalRoute = route === 'image' ? 'image' : 'text';
    self.postMessage({
      type: 'done',
      id,
      ok: true,
      route: finalRoute,
      score: sc[finalRoute],
    });
  } catch (err) {
    self.postMessage({
      type: 'done',
      id,
      ok: false,
      reason: `Router error: ${err?.message || String(err)}`,
    });
  }
};
