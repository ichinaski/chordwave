"""Upstream pins shared by export_models.py, export_demucs.py and mirror_models.py.

Bump a pin here only, then export and mirror again.
"""

BEAT_THIS_REPO = "https://github.com/CPJKU/beat_this"
BEAT_THIS_COMMIT = "b95c8ab0c58c2d9fcfd40508ae8dffbc05ac4f5c"
# Same share that beat_this/inference.py (CHECKPOINT_URL) downloads from.
BEAT_THIS_CKPT_BASE = "https://cloud.cp.jku.at/public.php/dav/files/7ik4RrBKTS273gp"

BTC_REPO = "https://github.com/jayg996/BTC-ISMIR19"
BTC_COMMIT = "2682317be668032e6e4b269ded36adaa2ad57df0"
BTC_CKPT_URL = f"{BTC_REPO}/raw/{BTC_COMMIT}/test/btc_model_large_voca.pt"

# facebookresearch/demucs is archived; this is its last commit. The checkpoint
# URLs are listed in demucs/remote/files.txt at this commit.
DEMUCS_REPO = "https://github.com/facebookresearch/demucs"
DEMUCS_COMMIT = "e976d93ecc3865e5757426930257e200846a520a"
DEMUCS_URL_BASE = "https://dl.fbaipublicfiles.com/demucs/hybrid_transformer"
# Meta's single-model checkpoints: name -> (signature, checksum, sha256, bytes).
# The checksum in the file name is the first 8 hex digits of its SHA-256.
DEMUCS_CHECKPOINTS = {
    "htdemucs": (
        "955717e8", "8726e21a", "8726e21a993978c7ba086d3872e7608d7d5bfca646ca4aca459ffda844faa8b4", 84141911,
    ),
    "htdemucs_6s": (
        "5c90dfd2", "34c22ccb", "34c22ccb381c6f9fdbf324f04e1e2fe21aaaf293f5ded163a162697ff9a02ddd", 54996327,
    ),
}

# The demucs code export_demucs.py runs: the maintained fork by the original
# author. Its htdemucs.py, spec.py and transformer.py match DEMUCS_COMMIT in
# everything the export uses. Also pinned in export_demucs.py's inline metadata.
DEMUCS_CODE_REPO = "https://github.com/adefossez/demucs"
DEMUCS_CODE_COMMIT = "829d21890023800713e5dd231c67e43ecc06069b"
# StemSplit's ONNX export patches for HTDemucs (segment, pos embedding, attention).
DEMUCS_ONNX_REPO = "https://github.com/StemSplit/demucs-onnx"
DEMUCS_ONNX_COMMIT = "5d78fe5cf5bd0ed0bd97bb0ee790ef36c9fecf85"

# Seconds to wait on any one network read.
HTTP_TIMEOUT = 60


def beat_this_ckpt_url(name: str) -> str:
    return f"{BEAT_THIS_CKPT_BASE}/{name}.ckpt"
