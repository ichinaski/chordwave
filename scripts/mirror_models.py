#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Builds the ChordWave model mirror (the contents of the Hugging Face repo
`ichinaski/chordwave-models`) in one directory, ready to upload:

    onnx/           our five ONNX exports (Beat This, BTC, HTDemucs 4-stem and 6-stem)
    source/         the upstream PyTorch checkpoints
    LICENSES/       copied from scripts/mirror/LICENSES/
    README.md       model card, copied from scripts/mirror/README.md
    manifest.json   SHA-256, size, upstream, revision, license, producedBy

Run `scripts/export_models.py` and `scripts/export_demucs.py` first. Their
outputs and `export_info.json` are read from `.cache/export/` (or
`--export-dir`) and `.cache/export-demucs/` (or `--demucs-export-dir`).
Exports made from a script with uncommitted changes are refused unless
`--allow-dirty` is given, and Demucs exports without `parityPassed: true` are
always refused.

Upstream pins come from `scripts/model_pins.py`, shared with the export
scripts, and each export's recorded upstream revision and checkpoint URL must
match them.

Downloads are kept in `.cache/models/` (or `--cache`, or
`CHORDWAVE_MODELS_CACHE`) and reused, so the script can be run again cheaply.
Every download is checked against a pinned SHA-256 and size, and the license
texts against the upstream files at their pinned commits.

    uv run scripts/mirror_models.py [--out .cache/mirror] [--export-dir .cache/export] [--demucs-export-dir .cache/export-demucs]

It never uploads anything.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys
import urllib.request
from dataclasses import dataclass
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
MIRROR_TEMPLATE = ROOT_DIR / "scripts" / "mirror"

sys.path.insert(0, str(ROOT_DIR / "scripts"))
from model_pins import (  # noqa: E402
    BEAT_THIS_CKPT_BASE, BEAT_THIS_COMMIT, BEAT_THIS_REPO, BTC_CKPT_URL, BTC_COMMIT, BTC_REPO,
    DEMUCS_CHECKPOINTS, DEMUCS_CODE_COMMIT, DEMUCS_CODE_REPO, DEMUCS_COMMIT, DEMUCS_ONNX_COMMIT,
    DEMUCS_ONNX_REPO, DEMUCS_REPO, DEMUCS_URL_BASE, HTTP_TIMEOUT, beat_this_ckpt_url,
)


@dataclass(frozen=True)
class Remote:
    """A file to download, with its pinned hash and size, and its manifest fields."""

    path: str  # path in the mirror
    url: str
    cache_name: str
    sha256: str
    bytes: int
    upstream: str
    upstream_rev: str
    produced_by: str
    sha256_prefix: str | None = None


def _meta(model: str, sig: str, checksum: str, sha256: str, size: int) -> Remote:
    """Meta's checkpoints are named `<sig>-<checksum>.th`, where the checksum is
    the first 8 hex digits of the file's SHA-256 (demucs/repo.py check_checksum,
    demucs/states.py save_with_checksum). Both the prefix and our pinned full
    hash are checked."""
    name = f"{sig}-{checksum}.th"
    return Remote(
        path=f"source/{model}-{sig}.th",
        url=f"{DEMUCS_URL_BASE}/{name}",
        cache_name=f"demucs/{name}",
        sha256=sha256,
        bytes=size,
        sha256_prefix=checksum,
        upstream=DEMUCS_REPO,
        upstream_rev=DEMUCS_COMMIT,
        produced_by=(
            f"copy of {DEMUCS_URL_BASE}/{name} ({model}), as listed in "
            f"demucs/remote/files.txt @ {DEMUCS_COMMIT}"
        ),
    )


REMOTES = [
    # Upstream checkpoints.
    Remote(
        path="source/beat_this-final0.ckpt",
        url=beat_this_ckpt_url("final0"),
        cache_name="beat_this-final0.ckpt",  # shared with export_models.py
        sha256="8c328b45f59d8dd3dff219253ff6a8d6482be57d0133a29140e2febbf8eb8331",
        bytes=81058141,
        upstream=BEAT_THIS_REPO,
        upstream_rev=BEAT_THIS_COMMIT,
        produced_by=f"copy of final0.ckpt from {BEAT_THIS_CKPT_BASE}, the share used by beat_this/inference.py @ {BEAT_THIS_COMMIT}",
    ),
    Remote(
        path="source/beat_this-small0.ckpt",
        url=beat_this_ckpt_url("small0"),
        cache_name="beat_this-small0.ckpt",
        sha256="6074be2c4d490c5f6101fcc374a1ec72ae93456e23bb6019783b849f5dc7d47b",
        bytes=8451101,
        upstream=BEAT_THIS_REPO,
        upstream_rev=BEAT_THIS_COMMIT,
        produced_by=f"copy of small0.ckpt from {BEAT_THIS_CKPT_BASE}, the share used by beat_this/inference.py @ {BEAT_THIS_COMMIT}",
    ),
    Remote(
        path="source/btc_model_large_voca.pt",
        url=BTC_CKPT_URL,
        cache_name=f"btc/{BTC_COMMIT}/btc_model_large_voca.pt",
        sha256="1673d23f8f9a55ae7f9e8b80a51da616debb22675b8d8b67ea6ce0ef37b0ab51",
        bytes=12229576,
        upstream=BTC_REPO,
        upstream_rev=BTC_COMMIT,
        produced_by=f"copy of test/btc_model_large_voca.pt from jayg996/BTC-ISMIR19 @ {BTC_COMMIT}",
    ),
    *(_meta(model, *pins) for model, pins in DEMUCS_CHECKPOINTS.items()),
]

# Our exports: mirror path -> file name in each export dir.
EXPORTS = {
    "onnx/beat_this_final0.onnx": "beat_this_final0.onnx",
    "onnx/beat_this_small0.onnx": "beat_this_small0.onnx",
    "onnx/btc_large.onnx": "btc_large.onnx",
}

DEMUCS_EXPORTS = {
    "onnx/htdemucs_fp32.onnx": "htdemucs_fp32.onnx",
    "onnx/htdemucs_6s_fp32.onnx": "htdemucs_6s_fp32.onnx",
}

# License texts in scripts/mirror/LICENSES/, checked word for word against upstream.
LICENSES = {
    "LICENSES/demucs.txt": f"https://raw.githubusercontent.com/facebookresearch/demucs/{DEMUCS_COMMIT}/LICENSE",
    "LICENSES/beat_this.txt": f"https://raw.githubusercontent.com/CPJKU/beat_this/{BEAT_THIS_COMMIT}/LICENSE",
    "LICENSES/btc.txt": f"https://raw.githubusercontent.com/jayg996/BTC-ISMIR19/{BTC_COMMIT}/LICENSE",
}


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def download(url: str, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_name(dst.name + ".part")
    print(f"  downloading {url}")
    req = urllib.request.Request(url, headers={"User-Agent": "chordwave-mirror-models/1.0"})
    with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as resp, open(tmp, "wb") as f:
        total = int(resp.headers.get("Content-Length") or 0)
        done, next_report = 0, 50 << 20
        while chunk := resp.read(1 << 20):
            f.write(chunk)
            done += len(chunk)
            if done >= next_report:
                print(f"    {done / 1e6:.0f} / {total / 1e6:.0f} MB")
                next_report += 50 << 20
    tmp.replace(dst)


def check(remote: Remote, path: Path) -> str | None:
    """Returns an error message, or None if the file matches its pin."""
    size = path.stat().st_size
    if size != remote.bytes:
        return f"size {size} != expected {remote.bytes}"
    digest = sha256_of(path)
    if digest != remote.sha256:
        return f"sha256 {digest} != expected {remote.sha256}"
    if remote.sha256_prefix is not None and not digest.startswith(remote.sha256_prefix):
        return f"sha256 {digest} does not start with {remote.sha256_prefix}"
    return None


def fetch(remote: Remote, cache: Path) -> Path:
    path = cache / remote.cache_name
    if path.exists():
        err = check(remote, path)
        if err is None:
            print(f"  cached {path}")
            return path
        print(f"  cached file {path} is bad ({err}); downloading again")
        path.unlink()
    download(remote.url, path)
    err = check(remote, path)
    if err is not None:
        bad = path.with_name(path.name + ".bad")
        path.replace(bad)
        raise SystemExit(f"{remote.url}: {err} (kept as {bad})")
    return path


def place(src: Path, dst: Path, sha256: str) -> None:
    """Copies src to dst unless dst already holds the same bytes."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists() and dst.stat().st_size == src.stat().st_size and sha256_of(dst) == sha256:
        return
    tmp = dst.with_name(dst.name + ".part")
    shutil.copyfile(src, tmp)
    tmp.replace(dst)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=Path, default=ROOT_DIR / ".cache" / "mirror", help="mirror directory (default .cache/mirror)")
    parser.add_argument(
        "--export-dir", type=Path,
        default=Path(os.environ.get("CHORDWAVE_EXPORT_DIR", ROOT_DIR / ".cache" / "export")),
        help="where export_models.py wrote its outputs (default: $CHORDWAVE_EXPORT_DIR or .cache/export)",
    )
    parser.add_argument(
        "--demucs-export-dir", type=Path,
        default=Path(os.environ.get("CHORDWAVE_DEMUCS_EXPORT_DIR", ROOT_DIR / ".cache" / "export-demucs")),
        help="where export_demucs.py wrote its outputs (default: $CHORDWAVE_DEMUCS_EXPORT_DIR or .cache/export-demucs)",
    )
    parser.add_argument(
        "--cache", type=Path,
        default=Path(os.environ.get("CHORDWAVE_MODELS_CACHE", ROOT_DIR / ".cache" / "models")),
        help="download cache (default: $CHORDWAVE_MODELS_CACHE or .cache/models)",
    )
    parser.add_argument("--allow-dirty", action="store_true", help="accept exports made from an uncommitted export script")
    parser.add_argument("--prune", action="store_true", help="delete files in --out that are not part of the mirror")
    args = parser.parse_args()
    out: Path = args.out.resolve()
    cache: Path = args.cache.resolve()
    export_dir: Path = args.export_dir.resolve()
    demucs_export_dir: Path = args.demucs_export_dir.resolve()

    manifest: dict[str, dict] = {}
    exported_ckpts: list[tuple[str, str, str]] = []

    # 1. Our Beat This and BTC exports.
    print(f"Exports from {export_dir}")
    info_path = export_dir / "export_info.json"
    if not info_path.exists():
        raise SystemExit(f"{info_path} is missing; run `uv run scripts/export_models.py --out {export_dir}` first")
    info = json.loads(info_path.read_text())
    for mirror_path, name in EXPORTS.items():
        meta = info.get(name)
        src = export_dir / name
        if meta is None or not src.exists():
            raise SystemExit(f"{name} is missing from {export_dir}; run export_models.py")
        if meta["dirty"] and not args.allow_dirty:
            raise SystemExit(f"{name} was exported from an uncommitted export_models.py; commit it and export again")
        remote = next(r for r in REMOTES if r.path == meta["checkpoint"])
        if (meta["upstream"], meta["upstreamRev"], meta["checkpointUrl"]) != (
            remote.upstream, remote.upstream_rev, remote.url
        ):
            raise SystemExit(
                f"{name} was exported from {meta['upstream']} @ {meta['upstreamRev']} ({meta['checkpointUrl']}), "
                f"but the pins say {remote.upstream} @ {remote.upstream_rev} ({remote.url}); export again"
            )
        digest = sha256_of(src)
        if digest != meta["sha256"] or src.stat().st_size != meta["bytes"]:
            raise SystemExit(f"{src} does not match export_info.json; export again")
        print(f"  {name}: parity {meta['parityMaxAbs']}")
        place(src, out / mirror_path, digest)
        commit = meta["commit"] + ("-dirty" if meta["dirty"] else "")
        manifest[mirror_path] = {
            "upstream": meta["upstream"],
            "upstreamRev": meta["upstreamRev"],
            "license": "MIT",
            "producedBy": f"{meta['script']} @ chordwave {commit}, torch {meta['torch']}, onnx {meta['onnx']}",
            "sha256": digest,
            "bytes": meta["bytes"],
        }
        exported_ckpts.append((name, meta["checkpoint"], meta["checkpointSha256"]))

    # 2. Our Demucs exports.
    print(f"Demucs exports from {demucs_export_dir}")
    demucs_info_path = demucs_export_dir / "export_info.json"
    if not demucs_info_path.exists():
        raise SystemExit(
            f"{demucs_info_path} is missing; run `uv run scripts/export_demucs.py --out {demucs_export_dir}` first"
        )
    demucs_info = json.loads(demucs_info_path.read_text())
    expected_demucs_code = f"{DEMUCS_CODE_REPO} @ {DEMUCS_CODE_COMMIT}"
    expected_export_patches = f"{DEMUCS_ONNX_REPO} @ {DEMUCS_ONNX_COMMIT}"
    for mirror_path, name in DEMUCS_EXPORTS.items():
        meta = demucs_info.get(name)
        src = demucs_export_dir / name
        if meta is None or not src.exists():
            raise SystemExit(f"{name} is missing from {demucs_export_dir}; run export_demucs.py")
        if meta["dirty"] and not args.allow_dirty:
            raise SystemExit(f"{name} was exported from an uncommitted export_demucs.py; commit it and export again")
        if meta.get("parityPassed") is not True:
            raise SystemExit(f"{name} does not have parityPassed=true in {demucs_info_path}; refusing to mirror")
        if meta.get("demucsCode") != expected_demucs_code or meta.get("exportPatches") != expected_export_patches:
            raise SystemExit(
                f"{name} was exported with demucsCode={meta.get('demucsCode')!r}, "
                f"exportPatches={meta.get('exportPatches')!r}; pins say {expected_demucs_code!r}, "
                f"{expected_export_patches!r}; export again"
            )
        remote = next(r for r in REMOTES if r.path == meta["checkpoint"])
        if (meta["upstream"], meta["upstreamRev"], meta["checkpointUrl"]) != (
            remote.upstream, remote.upstream_rev, remote.url
        ):
            raise SystemExit(
                f"{name} was exported from {meta['upstream']} @ {meta['upstreamRev']} ({meta['checkpointUrl']}), "
                f"but the pins say {remote.upstream} @ {remote.upstream_rev} ({remote.url}); export again"
            )
        digest = sha256_of(src)
        if digest != meta["sha256"] or src.stat().st_size != meta["bytes"]:
            raise SystemExit(f"{src} does not match export_info.json; export again")
        seg_snr = meta["parityCpuEp"]["segmentSnrDb"]
        print(f"  {name}: min segment SNR {min(seg_snr.values()):.1f} dB, stems {meta['stemOrder']}")
        place(src, out / mirror_path, digest)
        commit = meta["commit"] + ("-dirty" if meta["dirty"] else "")
        manifest[mirror_path] = {
            "upstream": meta["upstream"],
            "upstreamRev": meta["upstreamRev"],
            "license": "MIT",
            "stemOrder": meta["stemOrder"],
            "producedBy": (
                f"{meta['script']} @ chordwave {commit}, torch {meta['torch']}, "
                f"onnx {meta['onnx']}, onnxruntime {meta['onnxruntime']}"
            ),
            "sha256": digest,
            "bytes": meta["bytes"],
        }
        exported_ckpts.append((name, meta["checkpoint"], meta["checkpointSha256"]))

    # 3. Downloads: upstream checkpoints.
    print(f"Downloads (cache {cache})")
    for remote in REMOTES:
        src = fetch(remote, cache)
        digest = sha256_of(src)
        place(src, out / remote.path, digest)
        manifest[remote.path] = {
            "upstream": remote.upstream,
            "upstreamRev": remote.upstream_rev,
            "license": "MIT",
            "producedBy": remote.produced_by,
            "sha256": digest,
            "bytes": src.stat().st_size,
        }

    # The checkpoints we mirror must be the ones our exports were made from.
    for name, ckpt, ckpt_sha256 in exported_ckpts:
        if manifest[ckpt]["sha256"] != ckpt_sha256:
            raise SystemExit(f"{name} was exported from a different {ckpt} than the one mirrored")

    # 4. Model card and licenses, checked against upstream.
    print("Model card and licenses")
    for rel, url in LICENSES.items():
        ours = MIRROR_TEMPLATE / rel
        upstream_copy = cache / "licenses" / url.removeprefix("https://raw.githubusercontent.com/")
        if not upstream_copy.exists():
            download(url, upstream_copy)
        if ours.read_bytes() != upstream_copy.read_bytes():
            raise SystemExit(f"{ours} differs from {url}")
        place(ours, out / rel, sha256_of(ours))
    card = (MIRROR_TEMPLATE / "README.md").read_text()
    for commit in (DEMUCS_COMMIT, BEAT_THIS_COMMIT, BTC_COMMIT):
        if commit not in card:
            raise SystemExit(f"scripts/mirror/README.md does not name the pinned commit {commit}; update its license section")
    place(MIRROR_TEMPLATE / "README.md", out / "README.md", sha256_of(MIRROR_TEMPLATE / "README.md"))

    manifest = dict(sorted(manifest.items()))
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")

    # 5. Anything else in the output directory would end up in the upload.
    expected = {*manifest, *LICENSES, "README.md", "manifest.json"}
    extra = sorted(
        p.relative_to(out).as_posix() for p in out.rglob("*") if p.is_file() and p.relative_to(out).as_posix() not in expected
    )
    if extra:
        if args.prune:
            for rel in extra:
                print(f"  removing {rel}")
                (out / rel).unlink()
        else:
            print(f"WARNING: files in {out} that are not part of the mirror (use --prune):", file=sys.stderr)
            for rel in extra:
                print(f"  {rel}", file=sys.stderr)
            sys.exit(1)

    total = sum(e["bytes"] for e in manifest.values())
    print(f"\nMirror ready in {out}: {len(manifest)} model files, {total / 1e6:.1f} MB")
    for path, e in manifest.items():
        print(f"  {e['bytes']:>11,}  {e['sha256'][:16]}  {path}")


if __name__ == "__main__":
    main()
