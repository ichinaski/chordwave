---
license: mit
library_name: onnx
pipeline_tag: audio-to-audio
tags:
  - onnx
  - onnxruntime-web
  - webgpu
  - demucs
  - htdemucs
  - music-source-separation
  - beat-tracking
  - chord-recognition
  - beat-this
  - btc
---

# ChordWave models

Models used by [ChordWave](https://github.com/ichinaski/chordwave) for stem separation, beat tracking and chord recognition in the browser. `manifest.json` lists every file with its hash, source and license.

`onnx/` holds the ONNX models the app runs: Demucs v4 (`htdemucs`, `htdemucs_6s`), Beat This! (`final0`, `small0`) and BTC (large vocabulary). `source/` holds the original PyTorch checkpoints they were exported from.

## Credits

[Demucs](https://github.com/facebookresearch/demucs) by Meta AI. [Beat This!](https://github.com/CPJKU/beat_this) by CP JKU Linz. [BTC](https://github.com/jayg996/BTC-ISMIR19) by Jonggwon Park et al. Demucs ONNX export uses patches from [StemSplit/demucs-onnx](https://github.com/StemSplit/demucs-onnx).

## Licenses

All models are MIT licensed. License texts are in `LICENSES/`, copied from `facebookresearch/demucs` at `e976d93ecc3865e5757426930257e200846a520a`, `CPJKU/beat_this` at `b95c8ab0c58c2d9fcfd40508ae8dffbc05ac4f5c` and `jayg996/BTC-ISMIR19` at `2682317be668032e6e4b269ded36adaa2ad57df0`.
