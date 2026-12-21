
# AI Paint Studio

Live demo: **https://ai-painting-studio.cadbabcd.workers.dev**

Model weights (MagicBrush ONNX INT8): **https://huggingface.co/abcdcadb/magicbrush-onnx-int8**

---

## 1. Purpose

**AI Paint Studio** is a free, open-source **image analysis, drawing, and instruction-based image editing/generation tool** that runs **100% locally inside your web browser**.

- **No backend inference server** — all AI execution happens on your own device (WebAssembly CPU or WebGPU when available).
- **No login, no account, and no API keys** — no token limits or billing surprises.
- **Complete privacy** — drawings and uploaded photos never leave your browser.

---

## 2. How to Use

![AI Paint Studio Interface](./ui.png)

Using the tool is straightforward:

1. **Create or upload an image:**
   - Draw directly on the canvas using **Brush**, **Eraser**, **Color**, **Size**, **Undo**, and **Redo**.
   - Or click **Upload Image** to edit/analyze a photo (you can also draw on top of uploaded photos).
   - Use **Fill** (default, center-crops to native `512x512` for maximum sharpness with no borders) or **Fit** (keeps the full photo framing and automatically mirror-pads margins internally during diffusion before cropping back).
2. **Choose your models** (both dropdowns are ordered from strongest to fastest):
   - **VLM Model** for text review, critique, and personality analysis.
   - **Image Generator Model** for image editing and generation. Models that require hardware WebGPU are shown greyed out if your browser runs in Standard CPU Mode.
   - You can also use **Browse Local Folder...** if you prefer loading a compatible ONNX folder straight from your disk.
3. **Select an Output Type:**
   - If you already know what you want, pick **Text Review** or **Paint / Generate Image** directly — **this saves time** by skipping intent classification.
   - Otherwise, leave **Smart Auto** selected and let the local gatekeeper automatically decide whether your prompt is a text review, an image edit/generation, or an irrelevant/unsafe request.
4. **Enter a prompt (or load a preset):**
   - Click any built-in or saved (`★`) preset chip to **load its full prompt into the text box** (it does not auto-run, so you can inspect or edit it first).
   - Adjust **Edit Strength** (`0.15` to `1.00`) when editing images: lower values keep more of the original scene; higher values allow stronger changes.
   - Click **Run AI** (or **Save Preset** to store your own reusable prompt in browser `localStorage`).
5. **Save or manage files:**
   - Use **Save Drawing**, **Download Generated Image**, **Copy Text**, or **Save Result Card (PNG)**.
   - Expand **Manage Downloaded AI Models (Inspect / Free Storage)** at any time to inspect cached browser weights and delete unused/incompatible models.
6. **Tips:** MagicBrush is Text+Image=New Image while DreamShaper is Text->New Image, So if you want to create images from prompts, DreamShaper is better. But if you want to adjust image from prompts, MagicBrush should be picked because DreamShaper will interpret your original image to text first.
   

---

## 3. Structure

### System Design

```text
+-----------------------------------------------------------------------+
|                         Browser Main Thread                           |
|  2-Layer Canvas (Background Photo + Brush Strokes)  |  UI & Presets   |
|  - Fill (512x512 crop) / Fit (mirror-pad + crop)    |  localStorage   |
+---------------------------------+-------------------------------------+
                                  |
                                  v
+-----------------------------------------------------------------------+
|                    Gatekeeper Worker (CPU WASM)                       |
|  1. Safety check:       Xenova/toxic-bert (q8, ~105 MB)               |
|  2. Smart Auto router:  Xenova/bge-small-en-v1.5 (q8, ~34 MB, cls)    |
|     Outputs: unsafe / offtopic / image / text                         |
+-------------------+-----------------------------------+---------------+
                    |                                   |
        route = text|                                   |route = image
                    v                                   v
+------------------------------------+  +-------------------------------+
|            VLM Worker              |  |       Diffusion Worker        |
|  (@huggingface/transformers        |  |  (onnxruntime-web/wasm on CPU |
|   or Chrome Built-in Prompt API)   |  |   or /webgpu on GPU)          |
|  - Chrome Gemini Nano (built-in)   |  |  - MagicBrush Euler INT8      |
|  - Qwen2.5-VL 3B (GPU)             |  |  - DreamShaper 8 LCM (GPU)    |
|  - Qwen3-VL 2B (GPU)               |  |  - LCM DreamShaper v7 INT8    |
|  - SmolVLM 2B (GPU)                |  |  - SDXS-512 DreamShaper (GPU) |
|  - SmolVLM 500M (CPU/GPU)          |  |  - SDXS-512 INT8 (CPU/GPU)    |
|  - FastVLM 0.5B (CPU/GPU)          |  |  (Img2Img or Txt2Img via VLM) |
+------------------------------------+  +-------------------------------+
                    |                                   |
                    +-----------------+-----------------+
                                      v
      Browser Cache API (transformers-cache / ai-paint-diffusion-v1)
         Single-active-model slot lock (src/core/workerManager.js)
```

### Core Components

- **Gatekeeper (`src/workers/gatekeeper.worker.js`):** Uses two small dedicated models instead of prompting a tiny VLM to output fragile JSON:
  - `Xenova/toxic-bert` filters toxic, obscene, and NSFW requests.
  - `Xenova/bge-small-en-v1.5` routes prompts semantically between `image`, `text`, and `offtopic` (scored `19/19` on our local holdout test set, vs. `4/19` on forced-logit `Qwen2.5-0.5B-Instruct`).
- **VLM Worker (`src/workers/vlm.worker.js` & `src/ai/chromeAiClient.js`):** Handles image critique, description, and personality analysis. Supports Chrome's built-in Multimodal Prompt API (`Gemini Nano`) when available, plus downloadable ONNX VLMs via `@huggingface/transformers`.
- **Diffusion Worker (`src/workers/diffusion.worker.js`):** Handles instruction editing and image generation via `onnxruntime-web`. Uses `onnxruntime-web/wasm` on CPU (multi-threaded via `SharedArrayBuffer` when `crossOriginIsolated` is true) and `onnxruntime-web/webgpu` when hardware WebGPU is available. Models are loaded sequentially and released between stages to keep browser memory usage low.
- **MagicBrush Quantization (`scripts/export_magicbrush_int8.py`):**
  - The default CPU-compatible editing model is **MagicBrush** (`vinesmsuic/magicbrush-jul7`, an 8-channel SD 1.5 instruction-editing fine-tune of `InstructPix2Pix`), exported using **weight-only INT8 (`DequantizeLinear`)** rather than `quantize_dynamic` (`ConvInteger`).
  - Why: dynamic `ConvInteger` activation quantization introduces blocky artifacts and color casts in diffusion UNets. Weight-only INT8 stores weights compactly on disk (`unet/model_int8.onnx.data`, plus `text_encoder/model.onnx`) and dequantizes back to exact FP32 math at runtime, while `vae_encoder` and `vae_decoder` stay in FP32 to avoid banding.
  - Splitting the UNet graph and external data keeps every component under 32-bit browser `wasm32` allocation limits (~1.3 GB total). Inference runs `EulerAncestralDiscreteScheduler` (`timestep_spacing: "linspace"`, 3-branch CFG) across 10 steps.
  - Engineers can inspect and reproduce the full export and verification script in [`scripts/export_magicbrush_int8.py`](./scripts/export_magicbrush_int8.py).

### Hosting & Browser Isolation

- Hosted on **Cloudflare Workers Static Assets** (unlimited static bandwidth, supports custom HTTP headers).
- `public/_headers` sends:
  - `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: credentialless` to enable `SharedArrayBuffer` for multi-threaded CPU WASM without blocking Hugging Face CORS downloads.
  - `Referrer-Policy: no-referrer` so Hugging Face serves model weights cleanly to `*.workers.dev` origins.
- `vite.config.js` and `public/.assetsignore` exclude the two >25 MiB fallback WebGPU WASM binaries (`asyncify` and `jsep`) from `dist/assets/` to stay within Cloudflare's 25 MiB per-file asset cap; CPU WASM (`ort-wasm-simd-threaded.wasm`) and JSPI WebGPU (`ort-wasm-simd-threaded.jspi.wasm`) are served directly from `/ort/`.

### Repository Layout

```text
ai-paint-studio/
├── public/
│   ├── _headers                    # COOP, COEP (credentialless), Referrer-Policy
│   ├── .assetsignore               # Excludes >25 MiB fallback WASM files on Cloudflare
│   └── sw.js                       # Service worker for offline app shell caching
├── scripts/
│   └── export_magicbrush_int8.py   # Python ONNX export + weight-only INT8 script
├── gallery/                        # Sample output screenshots shown below
├── src/
│   ├── ai/                         # Main-thread worker clients & Chrome AI client
│   ├── canvas/                     # Dual-layer canvas engine & Fill/Fit mirror-pad utils
│   ├── config/                     # Model registry & built-in presets
│   ├── core/                       # Capability detection, cache manager, storage, locks
│   ├── styles/                     # Separated CSS modules
│   ├── ui/                         # Toolbar, prompt bar, status panel, progress bar, results
│   └── workers/                    # Gatekeeper, VLM, and Diffusion Web Workers
├── ui.png                          # Interface overview screenshot
└── vite.config.js                  # Build config, ORT asset plugin & local dev server
```

---

## 4. Drawbacks and How to Improve

### Current Drawbacks

1. **Slow on CPU (especially the first run):**
   Most users do not have hardware WebGPU enabled or available in their browser, so inference runs on CPU WebAssembly. The very first run is also slow because the browser must download and cache the model weights locally (`~140 MB` for Smart Auto, `~490 MB` for `SmolVLM 500M`, and `~1.3 GB` for `MagicBrush`).
2. **WebGPU paths are untested:**
   We do not have a WebGPU environment available for testing, so GPU-only models (`Qwen2.5-VL 3B`, `Qwen3-VL 2B`, `SmolVLM 2B`, `DreamShaper 8 LCM`, `SDXS-512 DreamShaper`) and WebGPU acceleration for `MagicBrush` have not been visually verified and may behave differently or require adjustments on real GPUs (and non-JSPI WebGPU browsers).
3. **Mobile browser tab limitation:**
   It can not run on a phone. The page can be loaded but `MagicBrush` does not have enough resources. 
4. **Model era and size trade-offs:**
   `MagicBrush` (SD 1.5 architecture) and `SmolVLM 500M` are constrained by 32-bit browser `wasm32` memory limits (~2–4 GiB per tab). Small VLMs can misread rough sketches or give quirky interpretations, and diffusion edits can occasionally over-smooth or misinterpret strong style prompts at `Edit Strength = 1.00`.
5. **Safety classifier scope:**
   `Xenova/toxic-bert` catches explicit obscenity, abuse, and graphic violence well, but is weaker on calm non-profane harmful instructions (such as weapons questions).
6. **Safari threading:**
   Safari does not support `COEP: credentialless`, so it falls back safely to single-threaded CPU WASM.

### How to Improve

- **Test and tune WebGPU:** Verify all GPU-only VLMs, WebGPU `MagicBrush`, and CDN fallback paths for browsers requiring `.jsep.wasm` or `.asyncify.wasm`.
- **Add stronger browser-ready models as runtimes improve:** Take advantage of WebGPU adoption and 64-bit WebAssembly (`Memory64`) to support newer instruction-editing models (such as quantized `FLUX.2 [klein]` or stronger VLMs) inside the browser.
- **Interactive masking / inpainting:** Allow targeted edits over specific brushed regions for higher control on complex scenes.
- **Step count & seed controls:** Expose sampling steps and random seed in the UI so users can trade speed for detail or reproduce/tweak a result.
- **Stronger moderation model:** Pair or swap `toxic-bert` with a dedicated multi-category moderation classifier once compact ONNX options are benchmarked.

---

## 5. Gallery

Below are real outputs captured directly from the live browser interface. Try adjusting prompts, `Edit Strength`, and `Fill`/`Fit` framing to explore what the models can do!

### Personality Analysis from a Sketch
![Personality Analysis Result](./gallery/mood.png)

- **Input:** Hand-drawn smiling face sketch on a blank white canvas.
- **Mode / Model:** `Text Review` — `SmolVLM 500M Instruct (~490 MB)` *(Edit Strength is shown at `0.20` in the UI, unused in Text Review mode).*
- **Prompt:** `Analyze the drawer personality traits, mood, and creative vibe based on this artwork. Be concise, observant, and fun.`
- **What happened:** The model picked up the smiling expression and positive mood, interpreting it as creative and optimistic—while also showing a typical small-VLM quirk by hallucinating symbols (`"X"`, `"Z"`, exclamation point) from minimalist line strokes.

### Drawing From a Blank Canvas
![Peaceful House Result](./gallery/house.png)

- **Input:** Blank white canvas (nothing uploaded or drawn).
- **Mode / Model:** `Smart Auto` (routed to image generation) — `MagicBrush Euler INT8 (10-Step Edit, ~1.3 GB)`.
- **Prompt:** `Draw a picture of a peaceful house near a river with nature around`
- **Edit Strength:** `1.00`
- **What happened:** Generated a clean, soft illustrated house with a small cottage, green trees, grass, and a blue river/pond on the right against light clouds.

### Drawing From a Blank Canvas — LCM DreamShaper Comparison
![Peaceful House with LCM DreamShaper](./gallery/house_dreamshaper.png)

- **Input:** Blank white canvas (nothing uploaded or drawn).
- **Mode / Model:** `Smart Auto` — `LCM DreamShaper v7 INT8 (8-Step Img2Img, ~1.24 GB)`.
- **Prompt:** `draw a picture of a peaceful house near a river with nature around`
- **Edit Strength:** `Auto (Text-Only, picked 1.00)` *(automatically used on a blank canvas)*.
- **What happened:** Generated a full-frame illustration of a wooden cabin surrounded by lush trees, wildflowers, distant mountains, and a rocky river flowing across the foreground—with none of the empty white margins seen in `house.png`. **Comparison:** `LCM DreamShaper v7` is noticeably better when drawing from a **blank canvas** because it excels at pure text-to-image generation, whereas `MagicBrush` is recommended when **editing or adjusting an existing photo or sketch** from a prompt.

### Restyling a Town into Traditional Chinese Architecture
![Chinese Town Style Result](./gallery/chinese_style.png)

- **Input:** Uploaded coastal town photo (`Fill`, `512x512`).
- **Mode / Model:** `Smart Auto` — `MagicBrush Euler INT8 (10-Step Edit, ~1.3 GB)`.
- **Prompt:** `Draw this picture again, keep the structure, but make the town look like a Chinese one`
- **Edit Strength:** `1.00`
- **What happened:** Kept the overall layout—bright sky, mountain line, shoreline, and teal water—while transforming the European coastal town into red-and-gold Chinese pagoda-style architecture set against green hills.

### Adding Objects While Preserving the Scene
![Godzilla Approaching Town Result](./gallery/godzillag.png)

- **Input:** Uploaded coastal town photo (`Fill`, `512x512`).
- **Mode / Model:** `Smart Auto` — `MagicBrush Euler INT8 (10-Step Edit, ~1.3 GB)`.
- **Prompt:** `Add Godzilla to it. Make it look like they are approaching the town`
- **Edit Strength:** `0.55`
- **What happened:** Left the town buildings, bell tower, mountains, and sky mostly intact while inserting three Godzilla-like creatures swimming across the water toward the shore.

### Strong Style Transformation Experiment (Ukiyo-e)
![Ukiyo-e Style Result](./gallery/ukiyo_style.png)

- **Input:** Uploaded coastal town photo (`Fill`, `512x512`).
- **Mode / Model:** `Paint / Generate Image` — `MagicBrush Euler INT8 (10-Step Edit, ~1.3 GB)`.
- **Prompt:** `Transform this image into a traditional ancient Japanese Ukiyo-e woodblock painting.`
- **Edit Strength:** `1.00`
- **What happened:** At full `Edit Strength = 1.00`, this prompt pushed the woodblock texture far enough to replace the town buildings with a dark sky band, pale yellow-blue horizon, and a minimalist boat silhouette on the water. Lowering **Edit Strength** (for example to `0.45–0.70`) or rephrasing the prompt yields very different results—experimenting with both is half the fun.

### Facial Expression Editing (Lenna)
![Happy Lenna Result](./gallery/happy_lenna.png)

- **Input:** Classic Lenna portrait (`Fill`, `512x512`).
- **Mode / Model:** `Smart Auto` — `MagicBrush Euler INT8 (10-Step Edit, ~1.3 GB)`.
- **Prompt:** `This is Lenna, adjust it to make her happier`
- **Edit Strength:** `0.80`
- **What happened:** Preserved the feathered hat, hair, shoulder, lighting, and mirror background while changing her neutral expression into a broad winking smile (with minor SD 1.5 facial/teeth artifacts typical of a compact quantized model).

---

Try uploading your own photos, sketching over them, mixing prompts with different **Edit Strength** values, and comparing **Fill** vs. **Fit** to see what you can create!

### Feedback & Suggestions

If you run into any bugs, test it on a WebGPU machine, or have ideas for improving models, speed, or features, please feel free to **open an Issue on GitHub** or **reach out directly via your preferred contact method** (My email is [gmail](mailto:officialquangsonle@gmail.com))— feedback and contributions are warmly welcome.

---

## Credits & Model Licenses

All model weights remain owned by their respective creators and are subject to their upstream licenses (please review each model card before commercial redistribution):

- [`vinesmsuic/magicbrush-jul7`](https://huggingface.co/vinesmsuic/magicbrush-jul7) (quantized copy hosted at [`abcdcadb/magicbrush-onnx-int8`](https://huggingface.co/abcdcadb/magicbrush-onnx-int8))
- [`HuggingFaceTB/SmolVLM-500M-Instruct`](https://huggingface.co/HuggingFaceTB/SmolVLM-500M-Instruct), [`HuggingFaceTB/SmolVLM-Instruct`](https://huggingface.co/HuggingFaceTB/SmolVLM-Instruct), and [`onnx-community/FastVLM-0.5B-ONNX`](https://huggingface.co/onnx-community/FastVLM-0.5B-ONNX)
- [`Xenova/bge-small-en-v1.5`](https://huggingface.co/Xenova/bge-small-en-v1.5) and [`Xenova/toxic-bert`](https://huggingface.co/Xenova/toxic-bert)
- Optional WebGPU/alternative models referenced in `src/config/models.config.js`: `Qwen2.5-VL-3B-Instruct-ONNX`, `Qwen3-VL-2B-Instruct-ONNX`, `dreamshaper-8-lcm-onnx-webgpu`, `lcm-dreamshaper-starter-onnx`, `sdxs-512-dreamshaper-onnx-webgpu`, and `Fcouprie/sdxs-512-texte-image`.


