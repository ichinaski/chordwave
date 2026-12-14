# ChordWave

ChordWave helps you learn songs by ear. Drop in a recording and it splits it into stems, finds the tempo, bars, chords and key, and lets you loop, slow down and transpose any part of it. Everything runs in your browser: your audio never leaves your machine.

Try it at [chordwave.ichinaski.com](https://chordwave.ichinaski.com).

![ChordWave with a song split into six stems](docs/images/screenshot.png)

## What it does

You can split a song into 4 stems (drums, bass, vocals, other) or 6 (adding guitar and piano), then mute, solo, pan and EQ each one. ChordWave detects the beat and bar grid, and the chords and key, all of which you can correct by hand. Playback can be slowed to 25% or transposed without changing the other, with a metronome locked to the bars. When you're done, save the whole thing as a `.chordwave` file, export the mix as M4A or WAV, or send the chords to [ChordSheet](https://chordsheet.ichinaski.com).

## How it works

ChordWave is a static React app with no backend. The heavy lifting happens in Web Workers, so the page stays responsive while models run.

```mermaid
flowchart LR
    file[Audio file] --> app[React UI]
    app <--> engine[Audio engine<br/>Web Audio + Signalsmith Stretch]
    app <--> workers[ML workers<br/>ONNX Runtime Web]
    hf[(Hugging Face<br/>model mirror)] -->|downloaded once, cached| workers
    workers --> demucs[Demucs<br/>stem separation]
    workers --> beat[Beat This!<br/>beats and bars]
    workers --> btc[BTC<br/>chords and key]
    app <--> storage[(IndexedDB + OPFS<br/>auto-save)]
    app --> out[.chordwave file<br/>M4A / WAV export<br/>ChordSheet link]
```

**Machine learning.** Three open models do the analysis: [Demucs](https://github.com/facebookresearch/demucs) for stems, [Beat This!](https://github.com/CPJKU/beat_this) for beats and downbeats, and [BTC](https://github.com/jayg996/BTC-ISMIR19) for chords. They run as ONNX models with ONNX Runtime Web, on the GPU through WebGPU where available and on the CPU through WebAssembly otherwise. The models are fetched from [our Hugging Face mirror](https://huggingface.co/ichinaski/chordwave-models) on first use, checked against known hashes, and cached by the browser.

**Audio.** Playback uses the Web Audio API, with [Signalsmith Stretch](https://github.com/Signalsmith-Audio/signalsmith-stretch) for changing speed and pitch independently. All tracks play from a single clock so stems stay in sync.

**Storage.** Projects save automatically to the browser (IndexedDB for project data, OPFS for audio), so a refresh never loses work. A `.chordwave` file is a ZIP holding the project and its audio, which you can open on another machine or share.

The code is split along the same lines: `src/components` for the UI, `src/audio` for playback and export, `src/ml` for the workers and models, `src/model` for project data and editing rules, and `src/storage` for saving and loading. [docs/DECISIONS.md](docs/DECISIONS.md) explains the main design choices.

## Browser support

ChordWave works best in Chrome or Edge. Safari 26+ also has WebGPU. Firefox and older Safari fall back to the CPU, which makes stem splitting slower. Firefox can't encode M4A, so it exports WAV instead.

## Running locally

You need Node.js 22.19 or later.

```sh
git clone https://github.com/ichinaski/chordwave.git
cd chordwave
npm install
npm run dev
```

See [docs/development.md](docs/development.md) for tests, working offline and the model scripts.

## License

MIT. See [LICENSE](LICENSE), and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for the models and libraries ChordWave uses.
