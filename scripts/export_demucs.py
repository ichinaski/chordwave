#!/usr/bin/env -S uv run --script
# /// script
# requires-python = "==3.12.*"
# dependencies = [
#     "torch==2.7.0",
#     "numpy==2.2.6",
#     "onnx==1.23.2",
#     "onnxruntime==1.31.1",
#     "demucs @ git+https://github.com/adefossez/demucs@829d21890023800713e5dd231c67e43ecc06069b",
#     "demucs-onnx @ git+https://github.com/StemSplit/demucs-onnx@5d78fe5cf5bd0ed0bd97bb0ee790ef36c9fecf85",
# ]
# [tool.uv]
# exclude-newer = "2026-12-14T00:00:00Z"
# ///
"""Exports Meta's HTDemucs checkpoints (htdemucs and htdemucs_6s) to ONNX,
with the STFT and inverse STFT left outside the model, in the caller.

Each model gets an fp32 file:

    htdemucs_fp32.onnx, htdemucs_6s_fp32.onnx

    inputs   mix         [1, 2, 343980]         float32
             spec        [1, 4, 2048, 336]      float32  (complex as channels)
    outputs  stems_time  [1, S, 2, 343980]      float32
             stems_spec  [1, S, 4, 2048, 336]   float32  (S = 4 or 6)

The graph is HTDemucs's own forward pass from just after `_spec`/`_magnitude`
to just before `_mask`/`_ispec`, including its normalization of both branches.
docs/demucs-dsp.md describes the arithmetic the caller must do. Constants
are folded by ONNX Runtime's basic optimization, and the script fails if any
shape-computing node is left.

Parity checks fail the script below threshold: one segment through our
pipeline against `apply_model(split=False)` (60 dB per stem), and a whole clip
through a NumPy copy of `apply_model`'s chunking against
`apply_model(split=True, overlap=0.25, shifts=0)` (same threshold).
It also checks a NumPy version of the DSP in docs/demucs-dsp.md
against PyTorch.

Outputs go to `.cache/export-demucs/` (or `--out`) with `export_info.json`
(commit, tool versions, pins, stem order, parity numbers). Fixtures for the
TypeScript DSP and the browser test go to `.cache/demucs-fixtures/` (or
`--fixtures`), indexed by `fixtures.json`. The checkpoints are downloaded into
`.cache/models/demucs/` (or `--cache`, the same cache mirror_models.py uses)
and checked against the SHA-256 and size pinned in `scripts/model_pins.py`.

    uv run scripts/export_demucs.py [--out DIR] [--fixtures DIR] [--cache DIR]

It warns when this file or the pins have uncommitted changes, because the
commit recorded in `export_info.json` would then not describe the code.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import math
import os
import subprocess
import sys
import time
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import torch

SCRIPT_PATH = Path(__file__).resolve()
ROOT_DIR = SCRIPT_PATH.parent.parent
PINS_PATH = SCRIPT_PATH.parent / "model_pins.py"

sys.path.insert(0, str(SCRIPT_PATH.parent))
from model_pins import (  # noqa: E402
    DEMUCS_CHECKPOINTS, DEMUCS_CODE_COMMIT, DEMUCS_CODE_REPO, DEMUCS_COMMIT, DEMUCS_ONNX_COMMIT,
    DEMUCS_ONNX_REPO, DEMUCS_REPO, DEMUCS_URL_BASE, HTTP_TIMEOUT,
)

MODELS = ("htdemucs", "htdemucs_6s")
STEMS = {
    "htdemucs": ["drums", "bass", "other", "vocals"],
    "htdemucs_6s": ["drums", "bass", "other", "vocals", "guitar", "piano"],
}
SAMPLE_RATE = 44100
SEGMENT = 343980  # 7.8 s
NFFT = 4096
HOP = 1024
FRAMES = 336
BINS = 2048
OPSET = 17
OVERLAP = 0.25

SNR_MIN = 60.0
# Nodes that compute shapes at run time, which must not reach WebGPU.
DYNAMIC_OPS = {"Shape", "Size", "ConstantOfShape", "Range", "NonZero", "If", "Loop", "Scan"}
# Inputs (by position) that must be constants, so every shape is known up front.
STATIC_INPUTS = {
    "Reshape": (1,), "Expand": (1,), "Tile": (1,), "Slice": (1, 2, 3, 4), "Pad": (1, 2, 3),
    "Unsqueeze": (1,), "Squeeze": (1,), "Split": (1,), "ReduceSum": (1,), "Resize": (1, 2, 3),
}

EXPORT_INFO = "export_info.json"


# ---------------------------------------------------------------- utilities


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _script_commit() -> tuple[str, bool]:
    """The commit of this script and whether it (or the shared pins) has uncommitted changes."""
    def git(*args: str) -> str:
        return subprocess.run(
            ["git", "-C", str(ROOT_DIR), *args], check=True, capture_output=True, text=True
        ).stdout.strip()

    try:
        commit = git("rev-parse", "HEAD")
        dirty = bool(git("status", "--porcelain", "--", str(SCRIPT_PATH), str(PINS_PATH)))
    except (subprocess.CalledProcessError, FileNotFoundError):
        return "unknown", True
    return commit, dirty


def _check_installed(dist: str, repo: str, commit: str) -> None:
    """The inline metadata repeats the pins in model_pins.py; make sure they agree."""
    direct = importlib.metadata.distribution(dist).read_text("direct_url.json")
    info = json.loads(direct or "{}")
    got = (info.get("url", "").removesuffix(".git"), info.get("vcs_info", {}).get("commit_id"))
    if got != (repo, commit):
        raise SystemExit(f"{dist} is installed from {got}, but model_pins.py says {repo} @ {commit}")


def _checkpoint(name: str, cache: Path) -> tuple[Path, str]:
    """Meta's checkpoint for `name`, downloaded once into the shared cache and checked."""
    sig, checksum, sha256, size = DEMUCS_CHECKPOINTS[name]
    url = f"{DEMUCS_URL_BASE}/{sig}-{checksum}.th"
    path = cache / "demucs" / f"{sig}-{checksum}.th"

    def bad() -> str | None:
        if path.stat().st_size != size:
            return f"size {path.stat().st_size} != {size}"
        digest = _sha256(path)
        if digest != sha256 or not digest.startswith(checksum):
            return f"sha256 {digest} != {sha256}"
        return None

    if path.exists() and (err := bad()) is not None:
        print(f"  cached {path} is bad ({err}); downloading again")
        path.unlink()
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".part")
        print(f"  downloading {url}")
        req = urllib.request.Request(url, headers={"User-Agent": "chordwave-export-demucs/1.0"})
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as resp, open(tmp, "wb") as f:
            while chunk := resp.read(1 << 20):
                f.write(chunk)
        tmp.replace(path)
        if (err := bad()) is not None:
            path.replace(path.with_name(path.name + ".bad"))
            raise SystemExit(f"{url}: {err}")
    return path, url


def snr_db(ref: np.ndarray, est: np.ndarray) -> float:
    ref = ref.astype(np.float64)
    noise = np.sum((ref - est.astype(np.float64)) ** 2)
    return float("inf") if noise == 0 else float(10 * np.log10(np.sum(ref**2) / noise))


def highpass(x: np.ndarray, cutoff: float = 20.0) -> np.ndarray:
    """Removes everything below `cutoff` Hz (DC included) along the last axis, by FFT."""
    z = np.fft.rfft(x.astype(np.float64), axis=-1)
    z[..., : int(np.ceil(cutoff * x.shape[-1] / SAMPLE_RATE))] = 0
    return np.fft.irfft(z, n=x.shape[-1], axis=-1)


def per_stem_snr(names: list[str], ref: np.ndarray, est: np.ndarray) -> dict[str, float]:
    """ref, est: [S, 2, n]."""
    return {s: round(snr_db(ref[i], est[i]), 2) for i, s in enumerate(names)}


def _fmt(snrs: dict[str, float]) -> str:
    return ", ".join(f"{k} {v:.1f}" for k, v in snrs.items())


# ------------------------------------------------------------- test signal


def test_signal(n: int, seed: int = 20261214) -> np.ndarray:
    """A deterministic stereo mix in the shape of a song: kick, snare and hats,
    a bass line, piano chords, plucked arpeggios and a sung-like melody with
    vibrato and vowel formants, at 112 bpm in A minor. Returns float32 [2, n]."""
    sr = SAMPLE_RATE
    rng = np.random.default_rng(seed)
    out = np.zeros((2, n))
    beat = 60 / 112

    def midi(m: float) -> float:
        return 440.0 * 2 ** ((m - 69) / 12)

    def place(sig: np.ndarray, start_s: float, pan: float) -> None:
        start = int(round(start_s * sr))
        if start >= n:
            return
        sig = sig[: n - start]
        angle = (pan + 1) * math.pi / 4  # constant power, pan in [-1, 1]
        out[0, start:start + len(sig)] += math.cos(angle) * sig
        out[1, start:start + len(sig)] += math.sin(angle) * sig

    def tone(freq: float, dur: float, harmonics: list[float], decay: float, attack: float = 0.005,
             vibrato: float = 0.0, formants: tuple[float, ...] = ()) -> np.ndarray:
        t = np.arange(int(dur * sr)) / sr
        f = freq * 2 ** (vibrato * np.sin(2 * np.pi * 5.5 * t) * np.clip((t - 0.15) / 0.2, 0, 1) / 12)
        phase = 2 * np.pi * np.cumsum(f) / sr
        sig = np.zeros_like(t)
        for k, a in enumerate(harmonics, start=1):
            if k * freq > 16000:
                break
            if formants:
                a *= sum(np.exp(-(((k * freq) - fc) / 130) ** 2) for fc in formants) + 0.03
            sig += a * np.sin(k * phase)
        env = np.minimum(t / attack, 1) * np.exp(-t / decay)
        return sig * env

    chords = [57, 53, 48, 55]  # Am, F, C, G
    bar = 4 * beat
    for b in range(int(n / sr / bar) + 1):
        t0 = b * bar
        root = chords[b % 4]
        third = 3 if b % 4 == 0 else 4
        # Drums.
        for i in range(8):
            ts = t0 + i * beat / 2
            if i in (0, 4) or (i == 5 and b % 2):
                t = np.arange(int(0.35 * sr)) / sr
                f = 50 + 70 * np.exp(-t / 0.04)
                place(0.9 * np.sin(2 * np.pi * np.cumsum(f) / sr) * np.exp(-t / 0.12), ts, 0.0)
            if i in (2, 6):
                t = np.arange(int(0.2 * sr)) / sr
                noise = rng.standard_normal(len(t))
                place(0.35 * noise * np.exp(-t / 0.05) + 0.3 * np.sin(2 * np.pi * 185 * t) * np.exp(-t / 0.07), ts, 0.1)
            t = np.arange(int(0.06 * sr)) / sr
            hat = np.diff(rng.standard_normal(len(t) + 1)) * np.exp(-t / 0.012)
            place(0.12 * hat, ts, -0.4)
        # Bass on eighths.
        for i in range(8):
            note = root - 24 + (7 if i == 6 else 0)
            place(0.3 * tone(midi(note), beat / 2, [1 / k for k in range(1, 12)], 0.4), t0 + i * beat / 2, 0.0)
        # Piano chords on beats 1 and 3.
        for i in (0, 2):
            for j, m in enumerate((root - 12, root - 12 + third, root - 5, root)):
                harm = [0.9 ** k / k for k in range(1, 16)]
                place(0.09 * tone(midi(m) * (1 + 0.0007 * j), 2 * beat, harm, 0.9, attack=0.003), t0 + i * beat, 0.35)
        # Plucked arpeggio on sixteenths, second half of each bar.
        for i in range(8):
            m = (root, root + third, root + 7, root + 12)[i % 4]
            harm = [1 / k**1.2 for k in range(1, 20)]
            place(0.07 * tone(midi(m), beat / 2, harm, 0.12, attack=0.001), t0 + 2 * beat + i * beat / 4, -0.5)
        # Melody, one note per beat, vowel "ah".
        for i in range(4):
            m = (root + 12, root + 12 + third, root + 19, root + 12 + third)[(i + b) % 4]
            harm = [1 / k for k in range(1, 40)]
            place(0.12 * tone(midi(m), beat * 0.95, harm, 2.0, attack=0.04, vibrato=0.4,
                              formants=(750, 1150, 2800)), t0 + i * beat, 0.05)

    # No DC offset, like mastered audio; the worker removes the track mean
    # anyway, as demucs/api.py does.
    out -= out.mean(axis=1, keepdims=True)
    out *= 0.6 / np.abs(out).max()
    return out.astype(np.float32)


# ------------------------------------------------------ models and wrapper


def load_reference(path: Path) -> torch.nn.Module:
    from demucs.states import load_model

    model = load_model(str(path)).eval()
    return model


def model_settings(model: torch.nn.Module) -> dict:
    return {
        "class": type(model).__name__,
        "samplerate": model.samplerate,
        "audio_channels": model.audio_channels,
        "segmentLength": int(model.segment * model.samplerate),
        "nfft": model.nfft,
        "hop_length": model.hop_length,
        "cac": model.cac,
        "use_train_segment": model.use_train_segment,
    }


class LayoutA(torch.nn.Module):
    """HTDemucs's forward pass between `_spec`/`_magnitude` and `_mask`/`_ispec`.

    Rather than copying `HTDemucs.forward`, this runs it with those four
    methods swapped for the duration of the call: `_spec` returns the `spec`
    input, `_magnitude` passes it through, `_mask` records the denormalized
    spectral output, and `_ispec` contributes nothing, so the forward pass
    returns the denormalized time branch.
    """

    def __init__(self, model: torch.nn.Module):
        super().__init__()
        self.model = model

    def forward(self, mix: torch.Tensor, spec: torch.Tensor):
        m = self.model
        captured: dict[str, torch.Tensor] = {}

        def mask(z, x):
            captured["spec"] = x
            return x

        m._spec = lambda x: spec
        m._magnitude = lambda z: z
        m._mask = mask
        m._ispec = lambda z, length=None, scale=0: 0
        try:
            stems_time = m(mix)
        finally:
            for name in ("_spec", "_magnitude", "_mask", "_ispec"):
                m.__dict__.pop(name, None)
        return stems_time, captured["spec"]


def patch_for_export(model: torch.nn.Module) -> torch.nn.Module:
    """StemSplit's patches, minus the STFT ones, since the STFT stays outside the model."""
    import types

    from demucs_onnx.export.mha import onnx_friendly_mha_forward
    from demucs_onnx.export.pos_embed import disable_random_pos_shift
    from demucs_onnx.export.segment import coerce_segment_to_float

    coerce_segment_to_float(model)
    disable_random_pos_shift(model)
    for mod in model.modules():
        if isinstance(mod, torch.nn.MultiheadAttention):
            mod.forward = types.MethodType(onnx_friendly_mha_forward, mod)
    return model.eval()


def torch_spec(model: torch.nn.Module, mix: np.ndarray) -> np.ndarray:
    """mix [2, L] -> spec [1, 4, F, T], exactly as the model computes it."""
    with torch.no_grad():
        return model._magnitude(model._spec(torch.from_numpy(mix)[None])).numpy()


def torch_ispec(model: torch.nn.Module, stems_spec: np.ndarray) -> np.ndarray:
    """stems_spec [1, S, 4, F, T] -> spectral branch in time [1, S, 2, L]."""
    with torch.no_grad():
        return model._ispec(model._mask(None, torch.from_numpy(stems_spec)), SEGMENT).numpy()


# ---------------------------------------------- NumPy copy of the doc's DSP


def numpy_spec(mix: np.ndarray) -> np.ndarray:
    """docs/demucs-dsp.md, forward STFT. mix [2, L] -> [1, 4, F, T]."""
    w = 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(NFFT) / NFFT)
    out = np.zeros((1, 4, BINS, FRAMES))
    for c in range(2):
        xp = np.pad(mix[c].astype(np.float64), (1536, 1536 + FRAMES * HOP - SEGMENT), mode="reflect")
        frames = np.stack([xp[t * HOP: t * HOP + NFFT] for t in range(FRAMES)])
        z = np.fft.rfft(frames * w, axis=1)[:, :BINS] / math.sqrt(NFFT)
        out[0, 2 * c] = z.real.T
        out[0, 2 * c + 1] = z.imag.T
    return out


def numpy_ispec(stems_spec: np.ndarray) -> np.ndarray:
    """docs/demucs-dsp.md, inverse STFT. [1, S, 4, F, T] -> [1, S, 2, L]."""
    w = 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(NFFT) / NFFT)
    S = stems_spec.shape[1]
    out = np.zeros((1, S, 2, SEGMENT))
    for s in range(S):
        for c in range(2):
            z = np.zeros((FRAMES, BINS + 1), dtype=np.complex128)
            z[:, :BINS] = stems_spec[0, s, 2 * c].T + 1j * stems_spec[0, s, 2 * c + 1].T
            z[:, 0] = z[:, 0].real
            frames = np.fft.irfft(z, n=NFFT, axis=1) * math.sqrt(NFFT) * w
            acc = np.zeros(FRAMES * HOP + NFFT)  # index 0 is sample -1536
            for t in range(FRAMES):
                acc[t * HOP: t * HOP + NFFT] += frames[t]
            out[0, s, c] = acc[1536: 1536 + SEGMENT] / 1.5
    return out


# ------------------------------------------------------------- ONNX export


def shrink_broadcast_constants(model) -> int:
    """Constant folding expands some broadcasts into full-size constants (the
    frequency embedding becomes [1, 48, 512, 336], 33 MB). Where an elementwise
    node's constant is the same along an axis on which the other input already
    has the full size, keep one slice: broadcasting gives the same result.
    Returns the bytes saved."""
    import onnx
    from onnx import numpy_helper

    inferred = onnx.shape_inference.infer_shapes(model)
    shapes = {}
    for v in [*inferred.graph.input, *inferred.graph.value_info, *inferred.graph.output]:
        dims = v.type.tensor_type.shape.dim
        if all(d.HasField("dim_value") for d in dims):
            shapes[v.name] = [d.dim_value for d in dims]
    inits = {t.name: t for t in model.graph.initializer}
    uses = Counter(i for n in model.graph.node for i in n.input)
    saved = 0
    for n in model.graph.node:
        if n.op_type not in ("Add", "Sub", "Mul", "Div") or len(n.input) != 2:
            continue
        for ci, xi in ((0, 1), (1, 0)):
            c_name, x_name = n.input[ci], n.input[xi]
            if c_name not in inits or uses[c_name] != 1 or x_name not in shapes:
                continue
            c = numpy_helper.to_array(inits[c_name])
            x_shape = shapes[x_name]
            if c.size < 1 << 16 or c.ndim != len(x_shape):
                continue
            small = c
            for ax in range(c.ndim):
                if small.shape[ax] > 1 and x_shape[ax] == small.shape[ax]:
                    first = small.take([0], axis=ax)
                    if np.array_equal(np.broadcast_to(first, small.shape), small):
                        small = first
            if small.size < c.size:
                saved += c.nbytes - small.nbytes
                inits[c_name].CopyFrom(numpy_helper.from_array(np.ascontiguousarray(small), c_name))
    return saved


def check_static(model, S: int) -> None:
    """No shape computation left, every shape input constant, static I/O."""
    g = model.graph
    consts = {i.name for i in g.initializer} | {o for n in g.node if n.op_type == "Constant" for o in n.output}
    left = sorted({n.op_type for n in g.node if n.op_type in DYNAMIC_OPS})
    if left:
        raise SystemExit(f"dynamic-shape nodes left after folding: {left}")
    for n in g.node:
        for pos in STATIC_INPUTS.get(n.op_type, ()):
            if pos < len(n.input) and n.input[pos] and n.input[pos] not in consts:
                raise SystemExit(f"{n.op_type} {n.name} has a computed input {n.input[pos]!r}")
    domains = {n.domain for n in g.node}
    if domains - {"", "ai.onnx"}:
        raise SystemExit(f"non-standard op domains in graph: {domains}")
    want = {
        "mix": [1, 2, SEGMENT], "spec": [1, 4, BINS, FRAMES],
        "stems_time": [1, S, 2, SEGMENT], "stems_spec": [1, S, 4, BINS, FRAMES],
    }
    for v in [*g.input, *g.output]:
        dims = [d.dim_value if d.HasField("dim_value") else d.dim_param for d in v.type.tensor_type.shape.dim]
        if dims != want.get(v.name) or v.type.tensor_type.elem_type != 1:
            raise SystemExit(f"unexpected graph I/O {v.name} {dims} type {v.type.tensor_type.elem_type}")
    if [v.name for v in g.input] != ["mix", "spec"] or [v.name for v in g.output] != ["stems_time", "stems_spec"]:
        raise SystemExit("unexpected graph input or output names")


def export_fp32(name: str, ckpt: Path, out_dir: Path, tmp_dir: Path) -> Path:
    import onnx
    import onnxruntime as ort

    S = len(STEMS[name])
    model = patch_for_export(load_reference(ckpt))
    wrapper = LayoutA(model).eval()
    mix = torch.zeros(1, 2, SEGMENT)
    spec = torch.zeros(1, 4, BINS, FRAMES)
    raw = tmp_dir / f"{name}_raw.onnx"
    print(f"  exporting {raw.name}...")
    with torch.no_grad():
        torch.onnx.export(
            wrapper, (mix, spec), str(raw),
            input_names=["mix", "spec"], output_names=["stems_time", "stems_spec"],
            opset_version=OPSET, do_constant_folding=True, dynamo=False,
        )

    folded = tmp_dir / f"{name}_folded.onnx"
    print("  folding constants (ONNX Runtime, basic level)...")
    so = ort.SessionOptions()
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
    so.optimized_model_filepath = str(folded)
    ort.InferenceSession(str(raw), so, providers=["CPUExecutionProvider"])

    m = onnx.load(str(folded))
    # ONNX Runtime lists every domain it knows; keep only the ones used.
    used = {n.domain for n in m.graph.node} | {""}
    keep = [o for o in m.opset_import if o.domain in used]
    del m.opset_import[:]
    m.opset_import.extend(keep)
    for i, n in enumerate(m.graph.node):
        if not n.name:
            n.name = f"{n.op_type}_{i}"
    if [o.version for o in m.opset_import if o.domain in ("", "ai.onnx")] != [OPSET]:
        raise SystemExit(f"unexpected opset {m.opset_import}")
    saved = shrink_broadcast_constants(m)
    check_static(m, S)
    out = out_dir / f"{name}_fp32.onnx"
    onnx.save(m, str(out))
    onnx.checker.check_model(str(out))
    raw_nodes = len(onnx.load(str(raw), load_external_data=False).graph.node)
    print(f"  {out.name}: {raw_nodes} nodes exported, {len(m.graph.node)} after folding, "
          f"{out.stat().st_size / 1e6:.1f} MB ({saved / 1e6:.1f} MB of expanded constants shrunk)")
    return out


# ------------------------------------------------------------------ parity


def onnx_segment(ref: torch.nn.Module, sess, mix: np.ndarray) -> np.ndarray:
    """Our pipeline for one segment: PyTorch STFT, ONNX network, PyTorch iSTFT.
    mix [2, L] -> [S, 2, L]."""
    spec = torch_spec(ref, mix)
    st, ss = sess.run(["stems_time", "stems_spec"], {"mix": mix[None], "spec": spec})
    return (st + torch_ispec(ref, ss))[0]


def chunked(run, mix: np.ndarray, S: int) -> np.ndarray:
    """NumPy copy of apply_model(split=True, overlap, shifts=0) as the worker
    does it. run: [2, L] -> [S, 2, L]."""
    n = mix.shape[-1]
    L = SEGMENT
    stride = int((1 - OVERLAP) * L)
    half = L // 2
    weight = np.concatenate([np.arange(1, half + 1), np.arange(L - half, 0, -1)]).astype(np.float32)
    weight /= weight.max()
    out = np.zeros((S, 2, n), dtype=np.float32)
    total = np.zeros(n, dtype=np.float32)
    for offset in range(0, n, stride):
        length = min(n - offset, L)
        delta = L - length
        start = offset - delta // 2  # TensorChunk.padded: real audio around it
        lo, hi = max(0, start), min(n, start + L)
        chunk = np.zeros((2, L), dtype=np.float32)
        chunk[:, lo - start: hi - start] = mix[:, lo:hi]
        y = run(chunk)[..., delta // 2: delta // 2 + length]  # center_trim
        out[..., offset:offset + length] += weight[:length] * y
        total[offset:offset + length] += weight[:length]
    return out / total


def apply_ref(ref: torch.nn.Module, mix: np.ndarray, split: bool) -> np.ndarray:
    from demucs.apply import apply_model

    with torch.no_grad():
        return apply_model(ref, torch.from_numpy(mix)[None], shifts=0, split=split, overlap=OVERLAP)[0].numpy()


def apply_ref_track_normalized(ref: torch.nn.Module, mix: np.ndarray) -> np.ndarray:
    """apply_model with the track-level normalization of demucs/api.py."""
    from demucs.apply import apply_model

    wav = torch.from_numpy(mix)
    r = wav.mean(0)
    mean, std = r.mean(), r.std() + 1e-8
    with torch.no_grad():
        out = apply_model(ref, ((wav - mean) / std)[None], shifts=0, split=True, overlap=OVERLAP)
    return (out * std + mean)[0].numpy()


# ---------------------------------------------------------------- fixtures


class FixtureWriter:
    def __init__(self, root: Path):
        self.root = root
        self.bytes = 0
        root.mkdir(parents=True, exist_ok=True)
        for old in root.glob("*.f32"):
            old.unlink()

    def write(self, name: str, arr: np.ndarray, desc: str) -> dict:
        a = np.ascontiguousarray(arr, dtype="<f4")
        path = self.root / f"{name}.f32"
        a.tofile(path)
        self.bytes += a.nbytes
        return {"file": path.name, "shape": list(a.shape), "dtype": "float32", "description": desc}


# -------------------------------------------------------------------- main


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=Path, default=ROOT_DIR / ".cache" / "export-demucs",
                        help="output directory (default .cache/export-demucs)")
    parser.add_argument("--fixtures", type=Path, default=ROOT_DIR / ".cache" / "demucs-fixtures",
                        help="fixture directory (default .cache/demucs-fixtures)")
    parser.add_argument(
        "--cache", type=Path,
        default=Path(os.environ.get("CHORDWAVE_MODELS_CACHE", ROOT_DIR / ".cache" / "models")),
        help="download cache shared with mirror_models.py (default: $CHORDWAVE_MODELS_CACHE or .cache/models)",
    )
    parser.add_argument("--clip-seconds", type=float, default=30.0, help="length of the whole-clip parity check")
    parser.add_argument("--no-fixtures", action="store_true", help="skip writing fixtures")
    args = parser.parse_args()

    import onnx
    import onnxruntime as ort

    _check_installed("demucs", DEMUCS_CODE_REPO, DEMUCS_CODE_COMMIT)
    _check_installed("demucs-onnx", DEMUCS_ONNX_REPO, DEMUCS_ONNX_COMMIT)

    commit, dirty = _script_commit()
    if dirty:
        print(f"WARNING: {SCRIPT_PATH.name} or {PINS_PATH.name} has uncommitted changes (or git is unavailable); "
              "the exports will be marked dirty.", file=sys.stderr)

    out_dir: Path = args.out.resolve()
    cache: Path = args.cache.resolve()
    tmp_dir = out_dir / "tmp"
    out_dir.mkdir(parents=True, exist_ok=True)
    tmp_dir.mkdir(exist_ok=True)
    torch.manual_seed(0)
    t_start = time.time()

    # 1. Checkpoints and settings.
    print("Checkpoints")
    ckpts, refs, settings = {}, {}, {}
    for name in MODELS:
        ckpts[name] = _checkpoint(name, cache)
        refs[name] = load_reference(ckpts[name][0])
        settings[name] = model_settings(refs[name])
        if list(refs[name].sources) != STEMS[name]:
            raise SystemExit(f"{name} stem order {refs[name].sources} != {STEMS[name]}")
        print(f"  {name}: {settings[name]}, stems {refs[name].sources}")
    if settings["htdemucs"] != settings["htdemucs_6s"]:
        raise SystemExit(f"the two models differ in segment or STFT settings: {settings}")
    s = settings["htdemucs"]
    expected = {"class": "HTDemucs", "samplerate": SAMPLE_RATE, "audio_channels": 2, "segmentLength": SEGMENT,
                "nfft": NFFT, "hop_length": HOP, "cac": True, "use_train_segment": True}
    if s != expected:
        raise SystemExit(f"unexpected settings {s}, expected {expected}")

    clip = test_signal(int(args.clip_seconds * SAMPLE_RATE))
    seg = clip[:, :SEGMENT].copy()

    # 2. The doc's DSP, in NumPy, against PyTorch.
    ref4 = refs["htdemucs"]
    spec_pt = torch_spec(ref4, seg)
    spec_np = numpy_spec(seg)
    spec_err = float(np.abs(spec_np - spec_pt).max() / np.abs(spec_pt).max())
    probe = np.random.default_rng(1).standard_normal((1, 2, 4, BINS, FRAMES)).astype(np.float32)
    isp_pt = torch_ispec(ref4, probe)
    isp_err = float(np.abs(numpy_ispec(probe) - isp_pt).max() / np.abs(isp_pt).max())
    print(f"DSP in docs/demucs-dsp.md vs PyTorch, max relative error: spec {spec_err:.2g}, ispec {isp_err:.2g}")
    if spec_err > 1e-5 or isp_err > 1e-5:
        raise SystemExit("the NumPy DSP does not match PyTorch; docs/demucs-dsp.md is wrong")

    info_path = out_dir / EXPORT_INFO
    info: dict[str, dict] = {}
    report: dict[str, dict] = {}
    failures: list[str] = []

    for name in MODELS:
        ref = refs[name]
        stems = STEMS[name]
        S = len(stems)
        print(f"\n{name}")

        # PyTorch with the STFT split out, against the model itself: the split must be exact.
        with torch.no_grad():
            st, ss = LayoutA(ref)(torch.from_numpy(seg)[None], torch.from_numpy(torch_spec(ref, seg)))
        pt_pipeline = (st.numpy() + torch_ispec(ref, ss.numpy()))[0]
        ref_seg = apply_ref(ref, seg, split=False)
        split_err = float(np.abs(pt_pipeline - ref_seg).max())
        print(f"  PyTorch split vs apply_model(split=False): max abs {split_err:.2g}")
        if split_err > 1e-4:
            raise SystemExit("splitting the STFT out of the PyTorch model does not reproduce it")

        fp32 = export_fp32(name, ckpts[name][0], out_dir, tmp_dir)

        rep: dict = {"pytorchSplitMaxAbs": split_err}
        ref_clip = apply_ref(ref, clip, split=True)
        ref_clip_norm = apply_ref_track_normalized(ref, clip)
        rep["trackNormalizationSnrDb"] = per_stem_snr(stems, ref_clip, ref_clip_norm)
        print(f"  apply_model with vs without track-level normalization, SNR dB: {_fmt(rep['trackNormalizationSnrDb'])}")
        dc = 0.002
        rep["dcOffsetSnrDb"] = per_stem_snr(
            stems, highpass(ref_clip), highpass(apply_ref(ref, clip + dc, split=True)))
        print(f"  apply_model on the clip plus a {dc} DC offset, both high-passed at 20 Hz, SNR dB: "
              f"{_fmt(rep['dcOffsetSnrDb'])}")
        sess = ort.InferenceSession(str(fp32), providers=["CPUExecutionProvider"])
        t0 = time.time()
        est = onnx_segment(ref, sess, seg)
        dt = time.time() - t0
        seg_snr = per_stem_snr(stems, ref_seg, est)
        clip_est = chunked(lambda c: onnx_segment(ref, sess, c), clip, S)
        clip_snr = per_stem_snr(stems, ref_clip, clip_est)
        print(f"  {fp32.name}: one segment ({dt:.1f} s on CPU) SNR dB: {_fmt(seg_snr)}")
        print(f"  {fp32.name}: whole clip ({args.clip_seconds:.0f} s) SNR dB: {_fmt(clip_snr)}")
        passed = True
        for what, snrs in (("segment", seg_snr), ("whole clip", clip_snr)):
            low = {k: v for k, v in snrs.items() if v < SNR_MIN}
            if low:
                passed = False
                failures.append(f"{fp32.name} {what}: {low} below {SNR_MIN} dB")
        rep["fp32"] = {"segmentSnrDb": seg_snr, "wholeClipSnrDb": clip_snr, "cpuSecondsPerSegment": round(dt, 2),
                       "passed": passed}
        report[name] = rep

        sig, checksum, _, _ = DEMUCS_CHECKPOINTS[name]
        info[fp32.name] = {
            "upstream": DEMUCS_REPO,
            "upstreamRev": DEMUCS_COMMIT,
            "checkpoint": f"source/{name}-{sig}.th",
            "checkpointUrl": ckpts[name][1],
            "checkpointSha256": _sha256(ckpts[name][0]),
            "demucsCode": f"{DEMUCS_CODE_REPO} @ {DEMUCS_CODE_COMMIT}",
            "exportPatches": f"{DEMUCS_ONNX_REPO} @ {DEMUCS_ONNX_COMMIT}",
            "precision": "fp32",
            "stemOrder": stems,
            "sampleRate": SAMPLE_RATE,
            "segmentLength": SEGMENT,
            "nfft": NFFT,
            "hopLength": HOP,
            "inputs": {"mix": [1, 2, SEGMENT], "spec": [1, 4, BINS, FRAMES]},
            "outputs": {"stems_time": [1, S, 2, SEGMENT], "stems_spec": [1, S, 4, BINS, FRAMES]},
            "parityCpuEp": {
                "segmentSnrDb": rep["fp32"]["segmentSnrDb"],
                "wholeClipSnrDb": rep["fp32"]["wholeClipSnrDb"],
                "minSnrDb": SNR_MIN,
            },
            "parityPassed": rep["fp32"]["passed"],
            "script": "scripts/export_demucs.py",
            "commit": commit,
            "dirty": dirty,
            "python": sys.version.split()[0],
            "torch": torch.__version__,
            "onnx": onnx.__version__,
            "onnxruntime": ort.__version__,
            "opset": OPSET,
            "exportedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "sha256": _sha256(fp32),
            "bytes": fp32.stat().st_size,
        }
        info_path.write_text(json.dumps(info, indent=2) + "\n")

    for p in tmp_dir.iterdir():
        p.unlink()
    tmp_dir.rmdir()

    (out_dir / "parity_report.json").write_text(json.dumps(report, indent=2) + "\n")
    print(f"\nWrote {info_path} and parity_report.json")

    # 3. Fixtures.
    if not args.no_fixtures:
        write_fixtures(args.fixtures.resolve(), refs)

    print(f"\nDone in {(time.time() - t_start) / 60:.1f} min")
    for name in sorted(info):
        if name.startswith("htdemucs"):
            print(f"  {info[name]['bytes']:>11,}  {name}")
    if failures:
        print("\nPARITY FAILED:\n  " + "\n  ".join(failures), file=sys.stderr)
        sys.exit(1)


def write_fixtures(root: Path, refs: dict) -> None:
    """Two consecutive segments and a 1 s tail of the test signal, with PyTorch's outputs."""
    print(f"\nFixtures in {root}")
    tail = SAMPLE_RATE
    n = 2 * SEGMENT + tail
    clip = test_signal(n)
    fw = FixtureWriter(root)
    index: dict = {
        "format": "Each .f32 file is raw little-endian float32, row-major (C order), no header. "
                  "Shapes include the batch dimension of 1.",
        "generator": "test_signal() in scripts/export_demucs.py: a synthetic, deterministic song-like mix",
        "sampleRate": SAMPLE_RATE, "segmentLength": SEGMENT, "nfft": NFFT, "hopLength": HOP,
        "bins": BINS, "frames": FRAMES,
        "specChannels": ["left real", "left imag", "right real", "right imag"],
        "stemOrder": STEMS,
        "clip": {"length": n, "mix": fw.write("clip_mix", clip[None], "the whole clip, [1, 2, n]")},
        "segments": [],
        "wholeClip": {},
    }
    # Segment 1 carries only the 4-stem model, to keep the total size down.
    plan = [(0, MODELS), (1, ("htdemucs",))]
    for i, models in plan:
        offset = i * SEGMENT
        mix = clip[:, offset: offset + SEGMENT].copy()
        spec = torch_spec(refs["htdemucs"], mix)
        entry = {
            "index": i, "offset": offset, "length": SEGMENT,
            "mix": fw.write(f"seg{i}_mix", mix[None], "model input mix, clip[:, offset:offset+L]"),
            "spec": fw.write(f"seg{i}_spec", spec, "model input spec, _magnitude(_spec(mix))"),
            "models": {},
        }
        for name in models:
            ref = refs[name]
            if not np.array_equal(torch_spec(ref, mix), spec):
                raise SystemExit("the two models compute different spectrograms")
            with torch.no_grad():
                st, ss = LayoutA(ref)(torch.from_numpy(mix)[None], torch.from_numpy(spec))
            st, ss = st.numpy(), ss.numpy()
            branch = torch_ispec(ref, ss)
            if not np.array_equal(st + branch, apply_ref(ref, mix, split=False)[None]):
                raise SystemExit("stems_time + spec_branch is not the model's output")
            entry["models"][name] = {
                "stems_time": fw.write(f"seg{i}_{name}_stems_time", st, "model output stems_time"),
                "stems_spec": fw.write(f"seg{i}_{name}_stems_spec", ss, "model output stems_spec"),
                "spec_branch": fw.write(f"seg{i}_{name}_spec_branch", branch,
                                        "_ispec(_mask(stems_spec)), the spectral branch in time, [1, S, 2, L]"),
                "output": "not stored, to save space: stems_time + spec_branch in float32 is exactly the "
                          "model's output (apply_model(split=False)) on this segment",
            }
        index["segments"].append(entry)
    for name in MODELS:
        out = apply_ref(refs[name], clip, split=True)[None]
        index["wholeClip"][name] = {
            "apply_model": f"split=True, overlap={OVERLAP}, shifts=0, no track-level normalization",
            "output": fw.write(f"clip_{name}_output", out, "apply_model on the whole clip, [1, S, 2, n]"),
        }
    index["totalBytes"] = fw.bytes
    (root / "fixtures.json").write_text(json.dumps(index, indent=2) + "\n")
    print(f"  {len(list(root.glob('*.f32')))} files, {fw.bytes / 1e6:.0f} MB")


if __name__ == "__main__":
    main()
