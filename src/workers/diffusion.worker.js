import { AutoTokenizer, env } from '@huggingface/transformers';

env.allowLocalModels = false;
env.useBrowserCache = true;

let ort = null;
let ortKind = null;
let tokenizer = null;
let cachedUnet = null;
let cachedUnetId = null;

async function getOrt(useWebGPU, ortWasmPath) {
  const want = useWebGPU ? 'webgpu' : 'wasm';
  if (!ort || ortKind !== want) {
    ort = want === 'webgpu'
      ? await import('onnxruntime-web/webgpu')
      : await import('onnxruntime-web/wasm');
    ortKind = want;
  }
  const threads = self.crossOriginIsolated
    ? Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 2) - 1))
    : 1;
  if (want === 'webgpu') {
    const ver = typeof __ORT_VERSION__ !== 'undefined' ? __ORT_VERSION__ : ort.env.versions?.web;
    ort.env.wasm.wasmPaths = ver
      ? `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ver}/dist/`
      : ortWasmPath;
    ort.env.wasm.numThreads = ver ? 1 : threads;
  } else {
    ort.env.wasm.wasmPaths = ortWasmPath;
    ort.env.wasm.numThreads = threads;
  }
  ort.env.wasm.proxy = false;
  return ort;
}

function buildAlphasCumprod() {
  const arr = new Float32Array(1000);
  let prod = 1.0;
  const sStart = Math.sqrt(0.00085);
  const sEnd = Math.sqrt(0.012);
  for (let i = 0; i < 1000; i++) {
    const bSqrt = sStart + (i / 999) * (sEnd - sStart);
    prod *= 1.0 - bSqrt * bSqrt;
    arr[i] = prod;
  }
  return arr;
}
const ALPHAS_CUMPROD = buildAlphasCumprod();

async function getBytesFromLocalOrUrl(localFile, url, label, id, skipCache = false) {
  if (localFile) {
    self.postMessage({
      type: 'progress',
      id,
      stage: `Reading local ${label}...`,
      percent: null,
      detail: `${(localFile.size / 1e6).toFixed(1)} MB (${localFile.name})`,
    });
    return new Uint8Array(await localFile.arrayBuffer());
  }

  let cache = null;
  if (!skipCache) {
    cache = await caches.open('ai-paint-diffusion-v1');
    const hit = await cache.match(url);
    if (hit) return new Uint8Array(await hit.arrayBuffer());
  }

  let res;
  try {
    res = await fetch(url);
  } catch {
    throw new Error(
      `Network error fetching ${label}. Check your connection and open in a standard browser (not an in-app browser like LinkedIn).`
    );
  }
  if (!res.ok) throw new Error(`Failed loading ${label} (HTTP ${res.status})`);

  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    self.postMessage({
      type: 'progress',
      id,
      stage: skipCache ? `Loading ${label} from ./image_model...` : `Downloading ${label}...`,
      percent: total > 0 ? Math.round((loaded / total) * 100) : null,
      detail: `${(loaded / 1e6).toFixed(1)}${total ? ` / ${(total / 1e6).toFixed(1)}` : ''} MB`,
    });
  }

  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    bytes.set(chunks[i], offset);
    offset += chunks[i].byteLength;
    chunks[i] = null;
  }
  if (!skipCache && cache) {
    try {
      await cache.put(
        url,
        new Response(bytes, {
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(bytes.byteLength),
          },
        })
      );
    } catch (e) {
      if (e?.name === 'QuotaExceededError') {
        throw new Error('Browser storage is full. Delete unused cached models first.');
      }
    }
  }
  return bytes;
}

function randn(len) {
  const out = new Float32Array(len);
  for (let i = 0; i < len; i += 2) {
    const u1 = Math.max(1e-7, Math.random());
    const u2 = Math.random();
    const mag = Math.sqrt(-2.0 * Math.log(u1));
    out[i] = mag * Math.cos(2.0 * Math.PI * u2);
    if (i + 1 < len) out[i + 1] = mag * Math.sin(2.0 * Math.PI * u2);
  }
  return out;
}

function getGuidanceScaleEmbedding(wVal, dim = 256) {
  const w = wVal * 1000.0;
  const half = Math.floor(dim / 2);
  const embStep = Math.log(10000.0) / Math.max(1, half - 1);
  const out = new Float32Array(dim);
  for (let i = 0; i < half; i++) {
    const angle = w * Math.exp(-i * embStep);
    out[i] = Math.sin(angle);
    out[half + i] = Math.cos(angle);
  }
  return out;
}

async function encodeTextFromMetadata(txtSession, prompt, padZero) {
  const tok = tokenizer(prompt, { padding: 'max_length', max_length: 77, truncation: true });
  const rawIds = tok.input_ids.data;
  const padVal = padZero ? 0 : Number(tokenizer.eos_token_id ?? 49407);
  const feeds = {};

  for (const meta of txtSession.inputMetadata) {
    const lastDim = Array.isArray(meta.shape) && meta.shape.length > 0 ? meta.shape[meta.shape.length - 1] : 77;
    const seqLen = typeof lastDim === 'number' && lastDim > 0 ? lastDim : 77;
    const shape = Array.isArray(meta.shape) && meta.shape.length === 1 ? [seqLen] : [1, seqLen];
    const isMask = meta.name.toLowerCase().includes('mask');

    const vals = new Array(seqLen);
    for (let i = 0; i < seqLen; i++) {
      if (isMask) vals[i] = i < rawIds.length ? 1 : 0;
      else vals[i] = i < rawIds.length ? Number(rawIds[i]) : padVal;
    }

    if (meta.type === 'int64') {
      feeds[meta.name] = new ort.Tensor('int64', BigInt64Array.from(vals, (v) => BigInt(v)), shape);
    } else if (meta.type === 'int32') {
      feeds[meta.name] = new ort.Tensor('int32', Int32Array.from(vals), shape);
    } else {
      feeds[meta.name] = new ort.Tensor('float32', Float32Array.from(vals), shape);
    }
  }

  const out = await txtSession.run(feeds);
  return out[txtSession.outputNames[0]];
}

async function runUnetFromMetadata(session, sampleData, sampleChannels, tVal, condEmbeds, guidanceScale = 2.5) {
  const feeds = {};
  for (const meta of session.inputMetadata) {
    const lname = meta.name.toLowerCase();
    if (lname.includes('cond') && !lname.includes('enc')) {
      const lastDim = Array.isArray(meta.shape) && meta.shape.length > 0 ? meta.shape[meta.shape.length - 1] : 256;
      const dim = typeof lastDim === 'number' && lastDim > 0 ? lastDim : 256;
      const emb = getGuidanceScaleEmbedding(guidanceScale - 1.0, dim);
      feeds[meta.name] = new ort.Tensor('float32', emb, [1, dim]);
    } else if (lname.includes('time')) {
      const shape = Array.isArray(meta.shape) && meta.shape.length === 0 ? [] : [1];
      if (meta.type === 'int64') {
        feeds[meta.name] = new ort.Tensor('int64', new BigInt64Array([BigInt(tVal)]), shape);
      } else if (meta.type === 'int32') {
        feeds[meta.name] = new ort.Tensor('int32', new Int32Array([tVal]), shape);
      } else {
        feeds[meta.name] = new ort.Tensor('float32', new Float32Array([tVal]), shape);
      }
    } else if (lname.includes('enc') || lname.includes('text')) {
      feeds[meta.name] = condEmbeds;
    } else {
      feeds[meta.name] = new ort.Tensor('float32', sampleData, [1, sampleChannels, 64, 64]);
    }
  }

  const out = await session.run(feeds);
  return new Float32Array(out[session.outputNames[0]].data);
}

function resizeRGBA(imageData, targetW, targetH) {
  const src = new OffscreenCanvas(imageData.width, imageData.height);
  src.getContext('2d').putImageData(imageData, 0, 0);
  const dst = new OffscreenCanvas(targetW, targetH);
  const dCtx = dst.getContext('2d');
  dCtx.drawImage(src, 0, 0, targetW, targetH);
  return dCtx.getImageData(0, 0, targetW, targetH);
}

self.onmessage = async (event) => {
  const {
    type,
    id,
    prompt,
    imageData,
    strength = 0.55,
    isBlank = false,
    ignoreCanvas = false,
    manualParams = false,
    textGuidance = 7.5,
    imageLock = 1.48,
    cfg,
    localFiles = null,
    ortWasmPath,
    useWebGPU,
  } = event.data;

  if (type === 'dispose') {
    await cachedUnet?.release?.();
    cachedUnet = null;
    cachedUnetId = null;
    self.postMessage({ type: 'disposed', id });
    return;
  }

  if (type === 'run') {
    let txtSession = null;
    let encSession = null;
    let vaeSession = null;

    try {
      ort = await getOrt(useWebGPU, ortWasmPath);
      const ep = useWebGPU ? ['webgpu', 'wasm'] : ['wasm'];
      const skipCache = Boolean(cfg.skipCache);

      if (!tokenizer) {
        self.postMessage({ type: 'progress', id, stage: 'Loading prompt tokenizer...', percent: null, detail: '' });
        tokenizer = await AutoTokenizer.from_pretrained(cfg.tokenizerId);
      }

      const img512 = imageData ? resizeRGBA(imageData, 512, 512) : null;
      const isIp2p = cfg.sampler === 'ip2p_euler';
      const useZerosMode = Boolean(isBlank || ignoreCanvas);

      let txtBytes = await getBytesFromLocalOrUrl(localFiles?.textEncoder, cfg.textEncoder, `${cfg.label} (Text Encoder)`, id, skipCache);
      self.postMessage({ type: 'progress', id, stage: 'Encoding your prompt...', percent: null, detail: ep[0] });
      txtSession = await ort.InferenceSession.create(txtBytes, { executionProviders: ep });
      txtBytes = null;

      const condEmbeds = await encodeTextFromMetadata(txtSession, prompt, Boolean(cfg.padZero));
      const uncondEmbeds = isIp2p ? await encodeTextFromMetadata(txtSession, '', Boolean(cfg.padZero)) : null;
      await txtSession.release();
      txtSession = null;

      const latentLen = 1 * 4 * 64 * 64;
      let initLatents = null;
      const clampedStrength = Math.max(0.15, Math.min(1.0, Number(strength)));

      if ((localFiles?.vaeEncoder || cfg.vaeEncoder) && img512 && !useZerosMode && (isIp2p || clampedStrength < 1.0)) {
        let encBytes = await getBytesFromLocalOrUrl(localFiles?.vaeEncoder, cfg.vaeEncoder, `${cfg.label} (Image Encoder)`, id, skipCache);
        self.postMessage({ type: 'progress', id, stage: 'Reading your picture...', percent: null, detail: ep[0] });
        encSession = await ort.InferenceSession.create(encBytes, { executionProviders: ep });
        encBytes = null;

        const hw = 512 * 512;
        const rgbNeg1To1 = new Float32Array(3 * hw);
        for (let i = 0; i < hw; i++) {
          rgbNeg1To1[i] = img512.data[i * 4] / 127.5 - 1.0;
          rgbNeg1To1[hw + i] = img512.data[i * 4 + 1] / 127.5 - 1.0;
          rgbNeg1To1[2 * hw + i] = img512.data[i * 4 + 2] / 127.5 - 1.0;
        }

        const encOut = await encSession.run({
          [encSession.inputNames[0]]: new ort.Tensor('float32', rgbNeg1To1, [1, 3, 512, 512]),
        });
        const rawLat = encOut[encSession.outputNames[0]].data;
        initLatents = new Float32Array(latentLen);
        const scaleFactor = isIp2p ? 1.0 : 0.18215;
        for (let i = 0; i < latentLen; i++) initLatents[i] = rawLat[i] * scaleFactor;
        await encSession.release();
        encSession = null;
      }

      const runKey = localFiles ? `${cfg.id}:local` : `${cfg.id}:${cfg.unet}`;
      if (cachedUnetId !== runKey || !cachedUnet) {
        await cachedUnet?.release?.();
        cachedUnet = null;
        let unetBytes = await getBytesFromLocalOrUrl(localFiles?.unet, cfg.unet, `${cfg.label} (UNet Graph)`, id, skipCache);
        const opts = { executionProviders: ep };
        let unetDataBytes = null;

        if (localFiles?.unetData || cfg.unetData) {
          unetDataBytes = await getBytesFromLocalOrUrl(localFiles?.unetData, cfg.unetData, `${cfg.label} (UNet Weights)`, id, skipCache);
          const graphAscii = new TextDecoder('latin1').decode(unetBytes);
          const dataFile = localFiles?.unetData?.name || cfg.unetDataName || 'model_int8.onnx.data';
          const extPath = graphAscii.includes(`./${dataFile}`) ? `./${dataFile}` : dataFile;
          opts.externalData = [{ path: extPath, data: unetDataBytes }];
        }

        self.postMessage({ type: 'progress', id, stage: 'Preparing image generator...', percent: null, detail: ep[0] });
        cachedUnet = await ort.InferenceSession.create(unetBytes, opts);
        unetBytes = null;
        unetDataBytes = null;
        cachedUnetId = runKey;
      }

      let latentOut = new Float32Array(latentLen);
      let modeNote = '';

      if (isIp2p) {
        const numSteps = 10;
        const timesteps = [];
        const sigmas = [];
        for (let k = 0; k < numSteps; k++) {
          const tFloat = 999.0 * (1.0 - k / (numSteps - 1));
          const lo = Math.floor(tFloat);
          const hi = Math.min(999, Math.ceil(tFloat));
          const frac = tFloat - lo;
          const sLo = Math.sqrt((1.0 - ALPHAS_CUMPROD[lo]) / ALPHAS_CUMPROD[lo]);
          const sHi = Math.sqrt((1.0 - ALPHAS_CUMPROD[hi]) / ALPHAS_CUMPROD[hi]);
          timesteps.push(Math.round(tFloat));
          sigmas.push(sLo * (1.0 - frac) + sHi * frac);
        }
        sigmas.push(0.0);

        const guidanceScale = manualParams
          ? Number(textGuidance)
          : useZerosMode
            ? 7.5
            : 5.0 + clampedStrength * 4.5;
        const imgGuidance = useZerosMode
          ? 1.0
          : manualParams
            ? Number(imageLock)
            : Math.max(1.05, 2.0 - clampedStrength * 0.95);
        const modelTag = cfg.id === 'diff_magicbrush_int8' ? 'MagicBrush' : 'InstructPix2Pix';

        modeNote = useZerosMode
          ? ` (${ignoreCanvas ? 'Text-only override' : 'Auto blank-canvas zeros'}, Text Guidance ${guidanceScale.toFixed(1)})`
          : ` (Guidance ${guidanceScale.toFixed(1)}, Image Lock ${imgGuidance.toFixed(2)})`;

        let lat = randn(latentLen);
        const initSigma = sigmas[0];
        for (let i = 0; i < latentLen; i++) lat[i] *= initSigma;

        const zeros = new Float32Array(latentLen);
        const condImgLatents = useZerosMode || !initLatents ? zeros : initLatents;
        const sampleText = new Float32Array(latentLen * 2);
        const sampleUncond = new Float32Array(latentLen * 2);
        sampleText.set(condImgLatents, latentLen);
        sampleUncond.set(zeros, latentLen);

        const loopStart = performance.now();
        for (let k = 0; k < numSteps; k++) {
          const t = timesteps[k];
          const sFrom = sigmas[k];
          const sTo = sigmas[k + 1];
          const avgSec = k > 0 ? (performance.now() - loopStart) / 1000 / k : null;
          const etaText = avgSec
            ? ` (~${Math.round(avgSec)}s/step · ~${Math.max(1, Math.round((avgSec * (numSteps - k)) / 60))}m left)`
            : '';

          self.postMessage({
            type: 'progress',
            id,
            stage: `${modelTag} step ${k + 1}/${numSteps}${etaText}...`,
            percent: Math.round(((k + 1) / numSteps) * 100),
            detail: useZerosMode
              ? `${ignoreCanvas ? 'Ignore Canvas' : 'Blank Canvas'} | Guidance ${guidanceScale.toFixed(1)} | Threads: ${ort.env.wasm.numThreads}`
              : `Guidance ${guidanceScale.toFixed(1)} | Img ${imgGuidance.toFixed(2)} | Threads: ${ort.env.wasm.numThreads}`,
          });

          const scaleDiv = Math.sqrt(sFrom * sFrom + 1.0);
          for (let i = 0; i < latentLen; i++) {
            const v = lat[i] / scaleDiv;
            sampleText[i] = v;
            sampleUncond[i] = v;
          }

          const epsText = await runUnetFromMetadata(cachedUnet, sampleText, 8, t, condEmbeds);
          const epsUnc = await runUnetFromMetadata(cachedUnet, sampleUncond, 8, t, uncondEmbeds);
          const epsImg = useZerosMode
            ? epsUnc
            : await runUnetFromMetadata(cachedUnet, sampleText, 8, t, uncondEmbeds);

          const sUp = Math.min(sTo, Math.sqrt((sTo * sTo * (sFrom * sFrom - sTo * sTo)) / (sFrom * sFrom)));
          const sDown = Math.sqrt(Math.max(0, sTo * sTo - sUp * sUp));
          const dt = sDown - sFrom;
          const stepNoise = sTo > 0 ? randn(latentLen) : null;

          for (let i = 0; i < latentLen; i++) {
            const eps = useZerosMode
              ? epsUnc[i] + guidanceScale * (epsText[i] - epsUnc[i])
              : epsUnc[i] + guidanceScale * (epsText[i] - epsImg[i]) + imgGuidance * (epsImg[i] - epsUnc[i]);
            lat[i] += eps * dt;
            if (stepNoise) lat[i] += stepNoise[i] * sUp;
          }
        }
        latentOut = lat;
      } else if (cfg.sampler === 'lcm_img2img' || cfg.sampler === 'lcm4') {
        const fullSteps = cfg.sampler === 'lcm_img2img'
          ? [999, 879, 759, 639, 519, 399, 279, 159]
          : [999, 759, 499, 259];
        const activeCount = initLatents
          ? Math.max(1, Math.min(fullSteps.length, Math.round(fullSteps.length * clampedStrength)))
          : fullSteps.length;
        const timesteps = fullSteps.slice(fullSteps.length - activeCount);

        const sigmaData = 0.5;
        const tScale = 10.0;
        let x = randn(latentLen);
        if (initLatents) {
          const a0 = ALPHAS_CUMPROD[timesteps[0]];
          const s0 = Math.sqrt(a0);
          const n0 = Math.sqrt(1.0 - a0);
          for (let i = 0; i < latentLen; i++) x[i] = s0 * initLatents[i] + n0 * x[i];
        }

        const useScale = manualParams ? Number(textGuidance) * 0.4 : 2.5;
        for (let step = 0; step < timesteps.length; step++) {
          const t = timesteps[step];
          self.postMessage({
            type: 'progress',
            id,
            stage: `Painting step ${step + 1}/${timesteps.length}...`,
            percent: Math.round(((step + 1) / timesteps.length) * 100),
            detail: initLatents ? `Modifying canvas (strength ${clampedStrength.toFixed(2)})` : 'Generating new image',
          });
          const a_t = ALPHAS_CUMPROD[t];
          const sqrtA = Math.sqrt(a_t);
          const sqrtOneMinusA = Math.sqrt(1.0 - a_t);
          const eps = await runUnetFromMetadata(cachedUnet, x, 4, t, condEmbeds, useScale);

          const scaledT = t * tScale;
          const denom = scaledT * scaledT + sigmaData * sigmaData;
          const cSkip = (sigmaData * sigmaData) / denom;
          const cOut = scaledT / Math.sqrt(denom);

          const den = new Float32Array(latentLen);
          for (let i = 0; i < latentLen; i++) {
            const x0 = (x[i] - sqrtOneMinusA * eps[i]) / sqrtA;
            den[i] = cOut * x0 + cSkip * x[i];
          }

          if (step < timesteps.length - 1) {
            const aNext = ALPHAS_CUMPROD[timesteps[step + 1]];
            const sNext = Math.sqrt(aNext);
            const nNext = Math.sqrt(1.0 - aNext);
            const noise = randn(latentLen);
            x = new Float32Array(latentLen);
            for (let i = 0; i < latentLen; i++) x[i] = sNext * den[i] + nNext * noise[i];
          } else {
            latentOut = den;
          }
        }
      } else if (cfg.sampler === 'sdxs_int8') {
        self.postMessage({ type: 'progress', id, stage: 'Painting 512x512 image...', percent: null, detail: cfg.label });
        const alpha = 0.00466009508818388;
        const sqrtA = Math.sqrt(alpha);
        const sqrtOneMinusA = Math.sqrt(1.0 - alpha);
        const sample = randn(latentLen);
        const eps = await runUnetFromMetadata(cachedUnet, sample, 4, 999, condEmbeds);
        for (let i = 0; i < latentLen; i++) latentOut[i] = (sample[i] - sqrtOneMinusA * eps[i]) / sqrtA;
      } else {
        self.postMessage({ type: 'progress', id, stage: 'Painting 512x512 image...', percent: null, detail: cfg.label });
        const sigma = 14.614646911621094;
        const noise = randn(latentLen);
        const x = new Float32Array(latentLen);
        const scaled = new Float32Array(latentLen);
        const invNorm = 1.0 / Math.sqrt(sigma * sigma + 1.0);
        for (let i = 0; i < latentLen; i++) {
          x[i] = noise[i] * sigma;
          scaled[i] = x[i] * invNorm;
        }
        const eps = await runUnetFromMetadata(cachedUnet, scaled, 4, 999, condEmbeds);
        for (let i = 0; i < latentLen; i++) latentOut[i] = x[i] - sigma * eps[i];
      }

      if (!useWebGPU) {
        await cachedUnet.release();
        cachedUnet = null;
        cachedUnetId = null;
      }

      if (isIp2p || cfg.sampler === 'lcm_img2img' || cfg.sampler === 'lcm4') {
        for (let i = 0; i < latentLen; i++) latentOut[i] /= 0.18215;
      }

      let vaeBytes = await getBytesFromLocalOrUrl(localFiles?.vaeDecoder, cfg.vaeDecoder, `${cfg.label} (VAE Decoder)`, id, skipCache);
      self.postMessage({ type: 'progress', id, stage: 'Decoding final 512x512 image...', percent: null, detail: '' });
      vaeSession = await ort.InferenceSession.create(vaeBytes, { executionProviders: ep });
      vaeBytes = null;
      const decOut = await vaeSession.run({
        [vaeSession.inputNames[0]]: new ort.Tensor('float32', latentOut, [1, 4, 64, 64]),
      });
      const imgFloat = decOut[vaeSession.outputNames[0]].data;
      await vaeSession.release();
      vaeSession = null;

      const size = 512;
      const hw = size * size;
      const rgba = new Uint8ClampedArray(hw * 4);
      for (let i = 0; i < hw; i++) {
        rgba[i * 4] = Math.max(0, Math.min(255, Math.round((imgFloat[i] * 0.5 + 0.5) * 255)));
        rgba[i * 4 + 1] = Math.max(0, Math.min(255, Math.round((imgFloat[hw + i] * 0.5 + 0.5) * 255)));
        rgba[i * 4 + 2] = Math.max(0, Math.min(255, Math.round((imgFloat[2 * hw + i] * 0.5 + 0.5) * 255)));
        rgba[i * 4 + 3] = 255;
      }

      self.postMessage({
        type: 'done',
        id,
        ok: true,
        note: `${cfg.label} complete${modeNote}`,
        imageData: new ImageData(rgba, size, size),
      });
    } catch (err) {
      await txtSession?.release?.();
      await encSession?.release?.();
      await vaeSession?.release?.();
      self.postMessage({ type: 'done', id, ok: false, error: err?.message || String(err) });
    }
  }
};
