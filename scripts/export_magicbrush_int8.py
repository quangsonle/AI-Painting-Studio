import gc
import glob
import inspect
import os
import sys
import tempfile
import numpy as np
import onnx
import onnxruntime as ort
import torch
from PIL import Image
from diffusers import StableDiffusionInstructPix2PixPipeline, EulerAncestralDiscreteScheduler

OUT_DIR = os.path.abspath("exported-magicbrush-int8")
os.makedirs(OUT_DIR, exist_ok=True)


def find_latest_image():
    if len(sys.argv) > 1 and os.path.isfile(sys.argv[1]):
        return sys.argv[1]
    candidates = []
    for folder in ("~/Downloads", "~/Pictures"):
        d = os.path.expanduser(folder)
        for ext in ("*.png", "*.jpg", "*.jpeg", "*.webp"):
            candidates.extend(glob.glob(os.path.join(d, ext)))
    candidates = [c for c in candidates if not os.path.basename(c).startswith("diag_")]
    return max(candidates, key=os.path.getmtime) if candidates else None


def onnx_export(model, args, path, input_names, output_names):
    kwargs = dict(
        f=path,
        input_names=input_names,
        output_names=output_names,
        opset_version=14,
        do_constant_folding=True,
    )
    if "dynamo" in inspect.signature(torch.onnx.export).parameters:
        kwargs["dynamo"] = False
    torch.onnx.export(model, args, **kwargs)


def quantize_weights_only_int8(model):
    """Stores Conv/MatMul/Gemm weights as INT8 on disk, dequantized to exact FP32 at runtime."""
    init_map = {init.name: init for init in model.graph.initializer}
    removed_inits = set()
    added_inits = []
    dequant_cache = {}
    new_nodes = []
    q_count = 0

    for node in model.graph.node:
        skip_sensitive = "conv_in" in node.name or "conv_out" in node.name
        if node.op_type in ("Conv", "MatMul", "Gemm") and not skip_sensitive:
            for idx, inp_name in enumerate(list(node.input)):
                if inp_name not in init_map or inp_name in removed_inits and inp_name not in dequant_cache:
                    continue
                if inp_name in dequant_cache:
                    node.input[idx] = dequant_cache[inp_name]
                    continue

                arr = onnx.numpy_helper.to_array(init_map[inp_name])
                if arr.dtype != np.float32 or arr.size < 4096 or arr.ndim < 2:
                    continue

                q_name = f"{inp_name}__int8"
                sc_name = f"{inp_name}__scale"
                zp_name = f"{inp_name}__zp"
                dq_out = f"{inp_name}__fp32"

                if node.op_type == "Conv" and arr.ndim == 4:
                    max_abs = np.max(np.abs(arr), axis=(1, 2, 3))
                    scale = np.maximum(max_abs / 127.0, 1e-8).astype(np.float32)
                    q = np.clip(np.round(arr / scale[:, None, None, None]), -127, 127).astype(np.int8)
                    zp = np.zeros(scale.shape, dtype=np.int8)
                    dq_attrs = {"axis": 0}
                else:
                    max_abs = float(np.max(np.abs(arr)))
                    scale = np.array(max(max_abs / 127.0, 1e-8), dtype=np.float32)
                    q = np.clip(np.round(arr / scale), -127, 127).astype(np.int8)
                    zp = np.array(0, dtype=np.int8)
                    dq_attrs = {}

                removed_inits.add(inp_name)
                added_inits.append(onnx.numpy_helper.from_array(q, name=q_name))
                added_inits.append(onnx.numpy_helper.from_array(scale, name=sc_name))
                added_inits.append(onnx.numpy_helper.from_array(zp, name=zp_name))

                dq_node = onnx.helper.make_node(
                    "DequantizeLinear",
                    inputs=[q_name, sc_name, zp_name],
                    outputs=[dq_out],
                    name=f"DQ_{q_count}",
                    **dq_attrs,
                )
                new_nodes.append(dq_node)
                dequant_cache[inp_name] = dq_out
                node.input[idx] = dq_out
                q_count += 1

        new_nodes.append(node)

    kept_inits = [init for init in model.graph.initializer if init.name not in removed_inits]
    del model.graph.initializer[:]
    model.graph.initializer.extend(kept_inits + added_inits)
    del model.graph.node[:]
    model.graph.node.extend(new_nodes)
    print(f"  Applied weight-only INT8 DequantizeLinear to {q_count} weight tensors")
    return model


class TextEncoderWrapper(torch.nn.Module):
    def __init__(self, te):
        super().__init__()
        self.te = te

    def forward(self, input_ids):
        return self.te(input_ids=input_ids)[0]


class VaeEncoderWrapper(torch.nn.Module):
    def __init__(self, vae):
        super().__init__()
        self.vae = vae

    def forward(self, sample):
        return self.vae.encode(sample).latent_dist.mode()


class VaeDecoderWrapper(torch.nn.Module):
    def __init__(self, vae):
        super().__init__()
        self.vae = vae

    def forward(self, latent_sample):
        return self.vae.decode(latent_sample, return_dict=False)[0]


class UnetWrapper(torch.nn.Module):
    def __init__(self, unet):
        super().__init__()
        self.unet = unet

    def forward(self, sample, timestep, encoder_hidden_states):
        return self.unet(sample, timestep, encoder_hidden_states=encoder_hidden_states, return_dict=False)[0]


print("1/5 Loading original vinesmsuic/magicbrush-jul7...")
pipe = StableDiffusionInstructPix2PixPipeline.from_pretrained(
    "vinesmsuic/magicbrush-jul7", torch_dtype=torch.float32, safety_checker=None
)
tokenizer = pipe.tokenizer
tokenizer.save_pretrained(os.path.join(OUT_DIR, "tokenizer"))

print("2/5 Exporting text_encoder (weight-only INT8)...")
te_dir = os.path.join(OUT_DIR, "text_encoder")
os.makedirs(te_dir, exist_ok=True)
te_fp32 = os.path.join(te_dir, "model_fp32.onnx")
with torch.no_grad():
    onnx_export(
        TextEncoderWrapper(pipe.text_encoder).eval(),
        (torch.zeros((1, 77), dtype=torch.int32),),
        te_fp32,
        ["input_ids"],
        ["last_hidden_state"],
    )
del pipe.text_encoder
gc.collect()
te_m = quantize_weights_only_int8(onnx.load(te_fp32, load_external_data=True))
onnx.save_model(te_m, os.path.join(te_dir, "model.onnx"))
os.remove(te_fp32)
del te_m
gc.collect()

print("3/5 Exporting vae_encoder & vae_decoder...")
enc_dir = os.path.join(OUT_DIR, "vae_encoder")
dec_dir = os.path.join(OUT_DIR, "vae_decoder")
os.makedirs(enc_dir, exist_ok=True)
os.makedirs(dec_dir, exist_ok=True)
with torch.no_grad():
    onnx_export(
        VaeEncoderWrapper(pipe.vae).eval(),
        (torch.zeros((1, 3, 512, 512), dtype=torch.float32),),
        os.path.join(enc_dir, "model.onnx"),
        ["sample"],
        ["latent_sample"],
    )
    onnx_export(
        VaeDecoderWrapper(pipe.vae).eval(),
        (torch.zeros((1, 4, 64, 64), dtype=torch.float32),),
        os.path.join(dec_dir, "model.onnx"),
        ["latent_sample"],
        ["sample"],
    )
del pipe.vae
gc.collect()

print("4/5 Exporting 8-channel UNet...")
unet_dir = os.path.join(OUT_DIR, "unet")
os.makedirs(unet_dir, exist_ok=True)

with tempfile.TemporaryDirectory() as tmp_dir:
    tmp_fp32 = os.path.join(tmp_dir, "fp32.onnx")
    unet_wrapped = UnetWrapper(pipe.unet).eval()
    with torch.no_grad():
        onnx_export(
            unet_wrapped,
            (
                torch.zeros((1, 8, 64, 64), dtype=torch.float32),
                torch.tensor([999], dtype=torch.int64),
                torch.zeros((1, 77, 768), dtype=torch.float32),
            ),
            tmp_fp32,
            ["sample", "timestep", "encoder_hidden_states"],
            ["out_sample"],
        )
    del pipe, unet_wrapped
    gc.collect()

    print("5/5 Applying weight-only INT8 DequantizeLinear to UNet (exact FP32 compute)...")
    u_m = quantize_weights_only_int8(onnx.load(tmp_fp32, load_external_data=True))
    onnx.save_model(
        u_m,
        os.path.join(unet_dir, "model.onnx"),
        save_as_external_data=True,
        all_tensors_to_one_file=True,
        location="model_int8.onnx.data",
    )
    del u_m
    gc.collect()

print("\nExport complete! File sizes:")
for root, _, files in os.walk(OUT_DIR):
    for f in sorted(files):
        p = os.path.join(root, f)
        print(f"  {os.path.relpath(p, OUT_DIR):35s} {os.path.getsize(p)/1e6:8.1f} MB")

test_img_path ="68.jpg"
if test_img_path:
    print(f"\nVerifying ONNX (10 steps, PyTorch seed=42) on {test_img_path}...")
    img = Image.open(test_img_path).convert("RGB").resize((512, 512))
    arr = (np.array(img).astype(np.float32) / 127.5 - 1.0).transpose(2, 0, 1)[None, ...]

    te_sess = ort.InferenceSession(os.path.join(OUT_DIR, "text_encoder/model.onnx"))
    tok_cond = tokenizer("add a giant godzilla monster standing in the water", padding="max_length", max_length=77, truncation=True, return_tensors="np")["input_ids"].astype(np.int32)
    tok_uncond = tokenizer("", padding="max_length", max_length=77, truncation=True, return_tensors="np")["input_ids"].astype(np.int32)
    cond = te_sess.run(None, {"input_ids": tok_cond})[0]
    uncond = te_sess.run(None, {"input_ids": tok_uncond})[0]
    del te_sess

    enc_sess = ort.InferenceSession(os.path.join(OUT_DIR, "vae_encoder/model.onnx"))
    img_lat = enc_sess.run(None, {"sample": arr})[0]
    del enc_sess

    sched = EulerAncestralDiscreteScheduler.from_pretrained("vinesmsuic/magicbrush-jul7", subfolder="scheduler")
    sched.set_timesteps(10)
    gen = torch.Generator("cpu").manual_seed(42)
    lat = torch.randn((1, 4, 64, 64), generator=gen).numpy().astype(np.float32) * float(sched.init_noise_sigma)
    zeros_lat = np.zeros_like(img_lat)

    unet_sess = ort.InferenceSession(os.path.join(OUT_DIR, "unet/model.onnx"))
    for i, t in enumerate(sched.timesteps):
        scaled = sched.scale_model_input(torch.from_numpy(lat), t).numpy()
        t_arr = np.array([int(t)], dtype=np.int64)
        eps_text = unet_sess.run(None, {"sample": np.concatenate([scaled, img_lat], axis=1), "timestep": t_arr, "encoder_hidden_states": cond})[0]
        eps_img = unet_sess.run(None, {"sample": np.concatenate([scaled, img_lat], axis=1), "timestep": t_arr, "encoder_hidden_states": uncond})[0]
        eps_unc = unet_sess.run(None, {"sample": np.concatenate([scaled, zeros_lat], axis=1), "timestep": t_arr, "encoder_hidden_states": uncond})[0]
        eps = eps_unc + 7.5 * (eps_text - eps_img) + 1.5 * (eps_img - eps_unc)
        lat = sched.step(torch.from_numpy(eps), t, torch.from_numpy(lat), generator=gen).prev_sample.numpy()
        print(f"  Verify step {i+1}/10 complete")
    del unet_sess

    dec_sess = ort.InferenceSession(os.path.join(OUT_DIR, "vae_decoder/model.onnx"))
    out_img = dec_sess.run(None, {"latent_sample": lat / 0.18215})[0][0]
    out_rgb = np.clip((out_img.transpose(1, 2, 0) * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8)
    Image.fromarray(out_rgb).save("diag_onnx_verify.png")
    print("Saved diag_onnx_verify.png!")
