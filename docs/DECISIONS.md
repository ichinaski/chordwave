# Design decisions

The choices behind ChordWave that aren't obvious from the code.

## Project files

A `.chordwave` file is a ZIP archive, written and read in the browser with `fflate`. `project.json` is compressed, while the audio is stored as is, since it is already compressed. This keeps saving and opening fast.

The original audio is embedded byte for byte. Browsers can't reopen a file on disk by its path, so embedding it is what makes a project portable between machines. You can leave it out to get a small annotations-only file, which asks you to locate the audio when opened.

Stems are stored as 256 kbps M4A. WAV stems for a 4-minute song take around 200 MB, against about 30 MB for M4A. One catch: `mp4-muxer` doesn't record the AAC priming delay, so a reloaded stem sits about 21 ms late against the original track. Stems stay aligned with each other, and the original track is muted after a split, so in practice this rarely matters. Firefox has no `AudioEncoder`, so it saves projects without stems, and they can be split again.

On Chromium, Cmd/Ctrl+S saves over the open file using the File System Access API. Safari and Firefox download a new copy instead.

## Auto-save

Projects save to the browser as you work. Project data goes to IndexedDB after a short debounce, and audio goes to OPFS. Safari can't write OPFS files from the main thread, so there the audio goes to IndexedDB too. Switching songs cancels pending saves, and background writes check they still belong to the current song before writing.

## Models and ONNX Runtime

Every model comes from one Hugging Face repo, `ichinaski/chordwave-models`, pinned to a single commit (`MODEL_REV` in `src/ml/modelRegistry.ts`) with each file's size and SHA-256. A download is checked against both before it is cached. A cached file is only checked for size, so loading it doesn't stall on hashing. `VITE_MODEL_BASE_URL` points the app at another copy, such as a local server.

The ONNX Runtime `.wasm` is 28 MB, over Cloudflare's 25 MiB file limit, so production loads it from jsDelivr at the installed version (`src/ml/ortEnv.ts`). The small `.mjs` loader stays on our own origin, because ONNX Runtime's worker threads have to start from the site itself under COOP/COEP. `scripts/check-dist.mjs` fails the build if any file is over 20 MiB.

Demucs runs with its STFT outside the model, in TypeScript. [demucs-dsp.md](demucs-dsp.md) describes that arithmetic.

## Audio and analysis

Audio is resampled to 44.1 kHz for Demucs with a windowed sinc filter rather than linear interpolation, to avoid aliasing from 48 or 96 kHz sources.

Analyzing chords on a selection only processes that region plus 5 seconds either side, which keeps it fast on long recordings while giving BTC some context at the edges.

Halving or doubling the tempo works on the detected beat times rather than replacing them with an even grid, so the natural timing of a live performance is kept.

The metronome schedules clicks a short way ahead on the Web Audio clock, following playback speed and loops. Any pause, seek, speed or loop change cancels the scheduled clicks, so you never hear a stray one.

## ChordSheet export

**Export → Open in ChordSheet** turns the chords and sections into ChordSheet text (`src/model/sheetSeam.ts`) and opens [ChordSheet](https://chordsheet.ichinaski.com) with the sheet compressed into the URL. Nothing is uploaded.
