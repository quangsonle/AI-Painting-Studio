import {
  AutoProcessor,
  AutoModelForImageTextToText,
  RawImage,
  TextStreamer,
  InterruptableStoppingCriteria,
  env,
} from '@huggingface/transformers';

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.numThreads = 1;

let cachedKey = null;
let processor = null;
let model = null;
let stoppingCriteria = null;

function resolveDtype(hfId, useWebGPU, hasFP16) {
  if (hfId.includes('FastVLM')) {
    return { embed_tokens: 'q4', vision_encoder: 'q4', decoder_model_merged: 'q4' };
  }
  if (hfId.includes('Qwen2.5-VL') || hfId.includes('Qwen3-VL')) {
    return useWebGPU && hasFP16
      ? { embed_tokens: 'fp16', vision_encoder: 'fp16', decoder_model_merged: 'q4f16' }
      : { embed_tokens: 'fp32', vision_encoder: 'fp32', decoder_model_merged: 'q4' };
  }
  return useWebGPU && hasFP16
    ? { embed_tokens: 'fp16', vision_encoder: 'q4', decoder_model_merged: 'q4' }
    : { embed_tokens: 'fp32', vision_encoder: 'q4', decoder_model_merged: 'q4' };
}

async function loadVlm(hfId, useWebGPU, hasFP16, requestId) {
  const key = `${hfId}|${useWebGPU}|${hasFP16}`;
  if (cachedKey === key && processor && model) return;

  if (model?.dispose) await model.dispose();
  processor = null;
  model = null;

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
        stage: `Downloading ${hfId.split('/').pop()} (cached after 1st run)...`,
        percent,
        detail: `${(loaded / 1e6).toFixed(1)} / ${(total / 1e6).toFixed(1)} MB (${p.file.split('/').pop()})`,
      });
    } else if (p.status === 'ready') {
      self.postMessage({
        type: 'progress',
        id: requestId,
        stage: 'Loading VLM into memory...',
        percent: null,
        detail: useWebGPU ? 'Graphics Accelerated' : 'Standard CPU Mode',
      });
    }
  };

  processor = await AutoProcessor.from_pretrained(hfId, { progress_callback });
  const device = useWebGPU ? 'webgpu' : 'wasm';
  const dtype = resolveDtype(hfId, useWebGPU, hasFP16);

  model = await AutoModelForImageTextToText.from_pretrained(hfId, {
    device,
    dtype,
    progress_callback,
  });
  cachedKey = key;
}

self.onmessage = async (event) => {
  const { type, id, prompt, rawPrompt, routerMode = false, imageData, hfId, useWebGPU, hasFP16 } = event.data;

  if (type === 'cancel') {
    stoppingCriteria?.interrupt();
    return;
  }

  if (type === 'dispose') {
    if (model?.dispose) await model.dispose();
    processor = null;
    model = null;
    cachedKey = null;
    self.postMessage({ type: 'disposed', id });
    return;
  }

  if (type === 'run') {
    try {
      await loadVlm(hfId, useWebGPU, hasFP16, id);

      self.postMessage({
        type: 'progress',
        id,
        stage: routerMode
          ? `Smart Auto classifying request (${hfId.split('/').pop()})...`
          : `Running ${hfId.split('/').pop()}...`,
        percent: null,
        detail: useWebGPU ? 'Graphics Accelerated' : 'Standard CPU Mode — please wait...',
      });

      const { width, height, data } = imageData;
      const rgb = new Uint8ClampedArray(width * height * 3);
      for (let i = 0, j = 0; i < data.length; i += 4, j += 3) {
        rgb[j] = data[i];
        rgb[j + 1] = data[i + 1];
        rgb[j + 2] = data[i + 2];
      }
      const rawImg = new RawImage(rgb, width, height, 3);
      const isFastVlm = hfId.includes('FastVLM');
      const isSmolVlm = hfId.includes('SmolVLM');

      const instruction = prompt;

      let inputs;
      const prefill = (t) => (t.endsWith(' ') ? '{"image":' : ' {"image":');
      if (isFastVlm) {
        const messages = [{ role: 'user', content: `<image>${instruction}` }];
        let templated = processor.apply_chat_template(messages, { add_generation_prompt: true });
        if (routerMode) templated += prefill(templated);
        inputs = await processor(rawImg, templated, { add_special_tokens: false });
      } else if (isSmolVlm) {
        const messages = [{ role: 'user', content: [{ type: 'image' }, { type: 'text', text: instruction }] }];
        let templated = processor.apply_chat_template(messages, { add_generation_prompt: true });
        if (routerMode) templated += prefill(templated);
        inputs = await processor(templated, [rawImg], { do_image_splitting: false });
      } else {
        const messages = [{ role: 'user', content: [{ type: 'image' }, { type: 'text', text: instruction }] }];
        let templated = processor.apply_chat_template(messages, { add_generation_prompt: true });
        if (routerMode) templated += prefill(templated);
        inputs = await processor(templated, rawImg);
      }

      stoppingCriteria = new InterruptableStoppingCriteria();
      let streamedText = routerMode ? '{"image":' : '';
      let tokens = 0;

      const streamer = new TextStreamer(processor.tokenizer, {
        skip_prompt: true,
        skip_special_tokens: true,
        callback_function: (chunk) => {
          streamedText += chunk;
          tokens += 1;

          if (routerMode && streamedText.includes('}')) {
            stoppingCriteria.interrupt();
          }

          self.postMessage({
            type: 'token',
            id,
            text: streamedText,
            stage: routerMode
              ? `Reading intent... (${tokens} tokens)`
              : `Writing response... (${tokens} tokens)`,
          });
        },
      });

      const useGreedy = Boolean(rawPrompt || routerMode);
      const outputs = await model.generate({
        ...inputs,
        max_new_tokens: routerMode ? 14 : rawPrompt ? 65 : 160,
        do_sample: !useGreedy,
        temperature: useGreedy ? undefined : 0.65,
        top_p: useGreedy ? undefined : 0.9,
        repetition_penalty: 1.15,
        streamer,
        stopping_criteria: stoppingCriteria,
      });

      let finalText = streamedText.trim();
      if (!finalText || (routerMode && finalText === '{"image":')) {
        const sliced = outputs.slice(null, [inputs.input_ids.dims.at(-1), null]);
        const decoded = processor.batch_decode(sliced, { skip_special_tokens: true })[0].trim();
        finalText = routerMode ? `{"image":${decoded}` : decoded;
      }

      self.postMessage({ type: 'done', id, ok: true, text: finalText || 'Done.' });
    } catch (err) {
      self.postMessage({ type: 'done', id, ok: false, error: err?.message || String(err) });
    }
  }
};
