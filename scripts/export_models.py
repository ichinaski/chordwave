#!/usr/bin/env -S uv run --script
# /// script
# requires-python = "==3.12.*"
# dependencies = [
#     "torch==2.7.0",
#     "torchaudio==2.7.0",
#     "onnx==1.23.2",
#     "onnxruntime==1.32.0",
#     "numpy==2.2.6",
#     "einops==0.8.2",
#     "rotary-embedding-torch==0.8.6",
#     "soxr==0.5.0.post1",
#     "pyyaml==6.0.2",
# ]
# ///
"""Exports Beat This! (final0 and small0) and BTC (large_voca) PyTorch
checkpoints to ONNX, checking each export against PyTorch.

Outputs go to `.cache/export/` (or `--out`, or `CHORDWAVE_EXPORT_DIR`):
`beat_this_final0.onnx`, `beat_this_small0.onnx`, `btc_large.onnx`, and
`export_info.json`, which records the ChordWave commit of this script, the
tool versions, the upstream revisions and the parity numbers.
`scripts/mirror_models.py` reads that file to build the model mirror.

The pinned upstream repositories and checkpoints are downloaded into
`.cache/models/` (or `--cache`, or `CHORDWAVE_MODELS_CACHE`) and reused.

The environment is pinned in the inline metadata above, so run it with uv:
    uv run scripts/export_models.py                    # all three models
    uv run scripts/export_models.py beat_this_small0   # one model
    uv run scripts/export_models.py beat_this btc      # beat_this = final0 + small0
    uv run scripts/export_models.py --out /some/dir

Upstream pins live in `scripts/model_pins.py`, shared with mirror_models.py.
It warns when this file or the pins have uncommitted changes, because the commit recorded in
`export_info.json` would then not describe the code that made the export.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

SCRIPT_PATH = Path(__file__).resolve()
ROOT_DIR = SCRIPT_PATH.parent.parent

sys.path.insert(0, str(SCRIPT_PATH.parent))
from model_pins import (  # noqa: E402
    BEAT_THIS_COMMIT, BEAT_THIS_REPO, BTC_CKPT_URL, BTC_COMMIT, BTC_REPO, HTTP_TIMEOUT, beat_this_ckpt_url,
)

PINS_PATH = SCRIPT_PATH.parent / "model_pins.py"
BEAT_THIS_ZIP_URL = f"{BEAT_THIS_REPO}/archive/{BEAT_THIS_COMMIT}.zip"
BTC_ZIP_URL = f"{BTC_REPO}/archive/{BTC_COMMIT}.zip"

EXPORT_INFO = "export_info.json"


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _download_file(url: str, dst: Path) -> None:
    if dst.exists():
        return
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(dst.suffix + ".part")
    print(f"Downloading {url} -> {dst}...")
    req = urllib.request.Request(url, headers={"User-Agent": "chordwave-export-models/1.0"})
    with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as resp, open(tmp, "wb") as f:
        while chunk := resp.read(1 << 20):
            f.write(chunk)
    tmp.replace(dst)


def _ensure_github_repo(cache: Path, zip_url: str, expected_dir: Path) -> Path:
    if expected_dir.exists():
        return expected_dir
    zip_path = cache / f"{expected_dir.name}.zip"
    _download_file(zip_url, zip_path)
    print(f"Extracting {zip_path.name}...")
    # Extract into a fresh temp dir and rename into place, so an interrupted
    # extraction never leaves a half-filled directory that looks complete.
    with tempfile.TemporaryDirectory(dir=cache, prefix=".extract-") as tmp:
        with zipfile.ZipFile(zip_path, "r") as zf:
            zf.extractall(tmp)
        extracted = Path(tmp) / expected_dir.name
        if not extracted.is_dir():
            raise FileNotFoundError(f"{zip_path.name} has no top-level {expected_dir.name}/")
        extracted.rename(expected_dir)
    zip_path.unlink(missing_ok=True)
    return expected_dir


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


def export_beat_this(name: str, out_dir: Path, cache: Path) -> dict:
    """Exports one Beat This! checkpoint (final0 or small0).

    The model's hyperparameters are stored in the checkpoint, and upstream's
    `load_model` builds the right architecture from them (small0 has a smaller
    transformer than final0), so the same wrapper works for both.
    """
    out_path = out_dir / f"beat_this_{name}.onnx"
    src_dir = _ensure_github_repo(cache, BEAT_THIS_ZIP_URL, cache / f"beat_this-{BEAT_THIS_COMMIT}")
    ckpt_path = cache / f"beat_this-{name}.ckpt"
    _download_file(beat_this_ckpt_url(name), ckpt_path)

    if str(src_dir) not in sys.path:
        sys.path.insert(0, str(src_dir))
    from beat_this.inference import load_checkpoint, load_model

    class MaskedAttend(torch.nn.Module):
        def __init__(self, orig: torch.nn.Module):
            super().__init__()
            self.scale = orig.scale
            self.current_bias: torch.Tensor | None = None

        def forward(self, q: torch.Tensor, k: torch.Tensor, v: torch.Tensor) -> torch.Tensor:
            if self.scale is not None:
                default_scale = q.shape[-1] ** -0.5
                q = q * (self.scale / default_scale)
            return F.scaled_dot_product_attention(q, k, v, attn_mask=self.current_bias, dropout_p=0.0)

    class BeatThisCore(torch.nn.Module):
        """Adds a padding mask to every attention over time (not over frequency)."""

        def __init__(self, model: torch.nn.Module):
            super().__init__()
            self.model = model
            self._time_attends: list[MaskedAttend] = []
            for block in self.model.frontend.blocks:
                partial = getattr(block, "partial", None)
                if partial is not None and hasattr(partial, "attnT"):
                    masked = MaskedAttend(partial.attnT.attend)
                    partial.attnT.attend = masked
                    self._time_attends.append(masked)
            for layer in self.model.transformer_blocks.layers:
                attn = layer[0]
                masked = MaskedAttend(attn.attend)
                attn.attend = masked
                self._time_attends.append(masked)

        def forward(self, spect: torch.Tensor, mask: torch.Tensor):
            bias = (1.0 - mask).unsqueeze(1).unsqueeze(2) * (-1e4)
            for m in self._time_attends:
                m.current_bias = bias
            out = self.model(spect)
            for m in self._time_attends:
                m.current_bias = None
            return out["beat"], out["downbeat"]

    print(f"Loading Beat This! {name}...")
    hparams = load_checkpoint(str(ckpt_path))["hyper_parameters"]
    print("  hyperparameters: " + ", ".join(
        f"{k}={hparams[k]}" for k in ("transformer_dim", "ff_mult", "n_layers", "stem_dim") if k in hparams
    ))
    pt_model = load_model(str(ckpt_path), device="cpu").eval()
    core = BeatThisCore(pt_model).eval()
    n_params = sum(p.numel() for p in pt_model.parameters())
    print(f"  {n_params / 1e6:.2f} M parameters, {len(core._time_attends)} time-attention layers masked")
    assert core._time_attends, "No time attention found to mask"

    torch.manual_seed(0)
    spect = torch.randn(1, 1500, 128, dtype=torch.float32)
    mask = torch.ones(1, 1500, dtype=torch.float32)
    mask[0, 1200:] = 0.0

    with torch.inference_mode():
        pt_beat, pt_db = core(spect, mask)

    print(f"Exporting {out_path}...")
    torch.onnx.export(
        core,
        (spect, mask),
        str(out_path),
        input_names=["spect", "mask"],
        output_names=["beat", "downbeat"],
        opset_version=17,
        do_constant_folding=True,
        dynamo=False,
    )

    import onnx
    import onnxruntime as ort

    onnx.checker.check_model(str(out_path))
    sess = ort.InferenceSession(str(out_path), providers=["CPUExecutionProvider"])
    ort_beat, ort_db = sess.run(None, {"spect": spect.numpy(), "mask": mask.numpy()})
    err_b = float(np.abs(pt_beat.numpy() - ort_beat).max())
    err_d = float(np.abs(pt_db.numpy() - ort_db).max())
    print(f"Beat This! {name} ONNX parity max_abs: beat={err_b:.3g}, downbeat={err_d:.3g}, size={out_path.stat().st_size / 1e6:.1f} MB")
    assert err_b < 1e-3 and err_d < 1e-3, f"Parity failed: {err_b}, {err_d}"

    return {
        "upstream": BEAT_THIS_REPO,
        "upstreamRev": BEAT_THIS_COMMIT,
        "checkpoint": f"source/beat_this-{name}.ckpt",
        "checkpointUrl": beat_this_ckpt_url(name),
        "checkpointSha256": _sha256(ckpt_path),
        "parityMaxAbs": {"beat": err_b, "downbeat": err_d},
    }


def export_btc(out_dir: Path, cache: Path) -> dict:
    out_path = out_dir / "btc_large.onnx"
    src_dir = _ensure_github_repo(cache, BTC_ZIP_URL, cache / f"BTC-ISMIR19-{BTC_COMMIT}")
    ckpt_path = src_dir / "test" / "btc_model_large_voca.pt"
    if not ckpt_path.exists():
        raise FileNotFoundError(f"Missing BTC checkpoint at {ckpt_path}")

    import yaml
    if not hasattr(np, "float"):
        np.float = float  # type: ignore[attr-defined]
    if str(src_dir) not in sys.path:
        sys.path.insert(0, str(src_dir))
    import btc_model

    cfg = yaml.safe_load((src_dir / "run_config.yaml").read_text())
    cfg["feature"]["large_voca"] = True
    cfg["model"]["num_chords"] = 170
    model = btc_model.BTC_model(config=cfg["model"]).to("cpu")

    with torch.serialization.safe_globals([
        (np._core.multiarray.scalar, "numpy.core.multiarray.scalar"),
        np.dtype,
        np.dtypes.Float64DType,
    ]):
        ckpt = torch.load(ckpt_path, map_location="cpu", weights_only=True)
    model.load_state_dict(ckpt["model"])
    model.eval()

    class BTCProbs(torch.nn.Module):
        def __init__(self, m: torch.nn.Module):
            super().__init__()
            self.self_attn_layers = m.self_attn_layers
            self.output_projection = m.output_layer.output_projection

        def forward(self, features: torch.Tensor) -> torch.Tensor:
            attn_out, _ = self.self_attn_layers(features)
            logits = self.output_projection(attn_out)
            return F.softmax(logits, dim=-1)

    print("Loading BTC large_voca...")
    wrapper = BTCProbs(model).eval()
    torch.manual_seed(0)
    features = torch.randn(1, 108, 144, dtype=torch.float32)

    with torch.inference_mode():
        pt_probs = wrapper(features)

    print(f"Exporting {out_path}...")
    torch.onnx.export(
        wrapper,
        (features,),
        str(out_path),
        input_names=["features"],
        output_names=["probs"],
        opset_version=17,
        do_constant_folding=True,
        dynamo=False,
    )

    import onnx
    import onnxruntime as ort

    onnx.checker.check_model(str(out_path))
    sess = ort.InferenceSession(str(out_path), providers=["CPUExecutionProvider"])
    (ort_probs,) = sess.run(None, {"features": features.numpy()})
    err = float(np.abs(pt_probs.numpy() - ort_probs).max())
    print(f"BTC ONNX parity max_abs={err:.3g}, size={out_path.stat().st_size / 1e6:.1f} MB")
    assert err < 1e-4, f"BTC parity failed: {err}"

    return {
        "upstream": BTC_REPO,
        "upstreamRev": BTC_COMMIT,
        "checkpoint": "source/btc_model_large_voca.pt",
        "checkpointUrl": BTC_CKPT_URL,
        "checkpointSha256": _sha256(ckpt_path),
        "parityMaxAbs": {"probs": err},
    }


EXPORTERS = {
    "beat_this_final0": lambda out, cache: export_beat_this("final0", out, cache),
    "beat_this_small0": lambda out, cache: export_beat_this("small0", out, cache),
    "btc": export_btc,
}
OUTPUT_NAMES = {
    "beat_this_final0": "beat_this_final0.onnx",
    "beat_this_small0": "beat_this_small0.onnx",
    "btc": "btc_large.onnx",
}
ALIASES = {"beat_this": ["beat_this_final0", "beat_this_small0"]}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument(
        "models", nargs="*",
        help=f"which models to export: {', '.join([*EXPORTERS, *ALIASES])} (default: all)",
    )
    parser.add_argument(
        "--out", type=Path,
        default=Path(os.environ.get("CHORDWAVE_EXPORT_DIR", ROOT_DIR / ".cache" / "export")),
        help="output directory (default: $CHORDWAVE_EXPORT_DIR or .cache/export)",
    )
    parser.add_argument(
        "--cache", type=Path,
        default=Path(os.environ.get("CHORDWAVE_MODELS_CACHE", ROOT_DIR / ".cache" / "models")),
        help="download cache for upstream repos and checkpoints (default: $CHORDWAVE_MODELS_CACHE or .cache/models)",
    )
    args = parser.parse_args()

    selected: list[str] = []
    for m in args.models or list(EXPORTERS):
        for key in ALIASES.get(m, [m]):
            if key not in EXPORTERS:
                parser.error(f"unknown model {m!r}")
            if key not in selected:
                selected.append(key)

    commit, dirty = _script_commit()
    if dirty:
        print(
            f"WARNING: {SCRIPT_PATH.name} or {PINS_PATH.name} has uncommitted changes (or git is unavailable); "
            "the exports will be marked dirty and mirror_models.py will refuse them.",
            file=sys.stderr,
        )

    out_dir: Path = args.out.resolve()
    cache: Path = args.cache.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    cache.mkdir(parents=True, exist_ok=True)

    import onnx
    import onnxruntime as ort

    info_path = out_dir / EXPORT_INFO
    info = json.loads(info_path.read_text()) if info_path.exists() else {}
    for key in selected:
        entry = EXPORTERS[key](out_dir, cache)
        out_path = out_dir / OUTPUT_NAMES[key]
        info[OUTPUT_NAMES[key]] = {
            **entry,
            "script": "scripts/export_models.py",
            "commit": commit,
            "dirty": dirty,
            "python": sys.version.split()[0],
            "torch": torch.__version__,
            "onnx": onnx.__version__,
            "onnxruntime": ort.__version__,
            "opset": 17,
            "exportedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "sha256": _sha256(out_path),
            "bytes": out_path.stat().st_size,
        }
        info_path.write_text(json.dumps(info, indent=2) + "\n")
    print(f"Wrote {info_path}")


if __name__ == "__main__":
    main()
