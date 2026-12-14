# Demucs signal processing

ChordWave keeps the STFT and inverse STFT out of the ONNX file. The TypeScript side computes the spectrogram the model takes as input and turns its spectral output back into audio. This note gives the arithmetic exactly, derived from `demucs/htdemucs.py` (`_spec`, `_magnitude`, `_mask`, `_ispec`) and `demucs/spec.py` at `adefossez/demucs@829d21890023800713e5dd231c67e43ecc06069b`. That code is identical in these functions to `facebookresearch/demucs@e976d93`. `scripts/export_demucs.py` checks a NumPy copy of these formulas against PyTorch on every run, and its fixtures (in `.cache/demucs-fixtures/`, see the end) are what the TypeScript tests compare against.

## Constants

Both models (`htdemucs`, `htdemucs_6s`) use the same values, and the export script asserts it.

| Name | Value |
|---|---|
| sample rate | 44100 |
| segment length `L` | 343980 samples (7.8 s) |
| FFT size `N` | 4096 |
| hop `H` | 1024 (`N / 4`) |
| frames `T` | 336 (`ceil(L / H)`) |
| bins kept `F` | 2048 (bins 0 to 2047; bin 2048, Nyquist, is dropped) |
| stems `S` | 4: drums, bass, other, vocals. 6: the same, then guitar, piano |

All tensors are row-major (C order), float32, batch size 1.

## Model inputs and outputs

| Tensor | Shape | Meaning |
|---|---|---|
| `mix` | `[1, 2, L]` | the segment, channel 0 left, channel 1 right |
| `spec` | `[1, 4, F, T]` | STFT of `mix`, complex as channels |
| `stems_time` | `[1, S, 2, L]` | time branch output, per stem and channel |
| `stems_spec` | `[1, S, 4, F, T]` | spectral branch output, complex as channels |

The model normalizes both inputs itself (mean and standard deviation of `spec` over all its values, and of `mix` over both channels) and undoes it on both outputs. The TypeScript side does no normalization.

Channel order of the 4 spectrogram channels, in both `spec` and in each stem of `stems_spec`:

| channel | content |
|---|---|
| 0 | left, real |
| 1 | left, imaginary |
| 2 | right, real |
| 3 | right, imaginary |

So `spec[0, 2*c + p, f, t]` is the real part (`p = 0`) or imaginary part (`p = 1`) of channel `c`, bin `f`, frame `t`. Flat index: `((2*c + p) * F + f) * T + t`. Frames are the fastest-moving index, so one bin's values over time are contiguous, not one frame's bins.

For `stems_spec`, the flat index of stem `s` is `(((s * 4) + 2*c + p) * F + f) * T + t`.

## Forward STFT (`spec` from `mix`)

Window: periodic Hann of length 4096, `w[n] = 0.5 - 0.5 * cos(2*pi*n / 4096)` for `n = 0..4095` (`torch.hann_window` default, periodic).

Padding: reflect each channel of `x` (length `L`) by 1536 samples on the left and 1620 on the right, without repeating the edge sample (NumPy `np.pad(mode="reflect")`, PyTorch `F.pad(mode="reflect")`):

- left: `x[-i] = x[i]` for `i = 1..1536`
- right: `x[L - 1 + i] = x[L - 1 - i]` for `i = 1..1620`

1536 is `3 * H / 2`. 1620 is `1536 + (T * H - L)` = `1536 + 84`. The padded signal covers `x[-1536 .. 345599]`, 347136 samples.

Upstream then pads again by 2048 on each side (`torch.stft(center=True, pad_mode="reflect")`), takes 340 frames, and drops the first two and the last two (`z[..., 2:2+T]`). The dropped frames are the only ones that read the second padding, so it never affects the result. The equivalent, simpler description:

Frame `t` (`t = 0..335`) starts at `x[t*H - 1536]` and covers 4096 samples, `x[t*H - 1536 .. t*H + 2559]`, in the once-padded signal.

    X[c][t][f] = (1 / 64) * sum_{n=0..4095} w[n] * x_c[t*H - 1536 + n] * exp(-2*pi*i * f * n / 4096)

for `f = 0..2047`. The `1/64` is `1 / sqrt(4096)` (`normalized=True`). The sign of the exponent is the usual forward FFT sign. Then:

    spec[0, 2*c,     f, t] = Re X[c][t][f]
    spec[0, 2*c + 1, f, t] = Im X[c][t][f]

A real-input FFT of size 4096 on `w * frame`, scaled by 1/64, keeping bins 0 to 2047, gives exactly this. Reflect padding needs `L > 1620`, which always holds since every segment is `L` samples.

## Inverse STFT (one stem's spectral branch, in the time domain)

For stem `s` and channel `c`, build complex bins `Z[t][f] = stems_spec[0, s, 2*c, f, t] + i * stems_spec[0, s, 2*c + 1, f, t]` for `f = 0..2047`, and set bin 2048 to zero (upstream pads it back with a zero).

The imaginary part of bin 0 is ignored (`irfft` drops it). The model does output nonzero values there; they must not reach the result.

Each frame back in the time domain, for `k = 0..4095`:

    y_t[k] = (1 / 64) * ( Re Z[t][0] + 2 * sum_{f=1..2047} Re( Z[t][f] * exp(+2*pi*i * f * k / 4096) ) )

which is a real inverse FFT of size 4096 with the usual `1/N` scaling, multiplied by 64 (`sqrt(N)`); the net factor is `1/64`.

Overlap-add, windowed, with the same frame positions as the forward STFT:

    out_c[n] = (1 / E) * sum_t w[k] * y_t[k],   k = n - (t*H - 1536),   over the frames t with 0 <= k < 4096

for `n = 0..L-1`. `E` is the overlap-add of the squared window, `sum_t w[k]^2` over the same frames, plus the four all-zero frames upstream adds (two before, two after). With hop `N/4` and a periodic Hann window that sum is exactly 1.5 at every output sample (every `n` in `0..L-1` is covered by four frames), so divide by 1.5. Computing `E` from the window gives the same within float rounding.

Upstream does this as: pad `Z` with two zero frames on each side (340 frames), `torch.istft(center=True, normalized=True, length=347136)`, then keep samples `1536 .. 1536 + L - 1`.

## Final stem

    stem[s][c][n] = stems_time[0, s, c, n] + out_c[n]     (out_c from stem s's spectral output)

for each stem `s`, channel `c`, sample `n` of the segment. This is HTDemucs's `forward` (`x = xt + x`) with nothing else in between.

## Across segments (the worker, not the DSP)

The chunking follows `apply_model(split=True, overlap=0.25, shifts=0)`:

- stride `floor(0.75 * L)` = 257985, chunk offsets `0, 257985, 515970, ...` while the offset is below the track length
- each chunk is `L` samples, cut short at the end of the track. A chunk of length `len < L` (there can be more than one near the end) is padded to `L` with real audio from the track: it starts `floor((L - len) / 2)` samples before its offset, and only goes past the track's ends with zeros (`TensorChunk.padded`). After the model, the output is trimmed back to the middle `len` samples (`center_trim`)
- weight: a triangle over the whole segment, `weight[i] = (i + 1) / 171990` for `i < 171990` and `(L - i) / 171990` for `i >= 171990`; a short chunk uses `weight[0 .. len - 1]`, placed at its offset
- the track output is `sum(weight * chunk_out) / sum(weight)` at each sample

## Fixtures

`uv run scripts/export_demucs.py` writes them to `.cache/demucs-fixtures/` (not committed). `fixtures.json` lists every file with its shape, dtype, and meaning; each `.f32` file is raw little-endian float32 in row-major order with no header. Read one in Node with `new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4)` on a `fs.readFileSync` buffer.

The test signal is synthetic and deterministic (`test_signal()` in the script: drums, bass, piano, plucks and a sung-like melody, zero mean), 2 segments plus 1 s: 732060 samples.

| Files | Shape | What |
|---|---|---|
| `clip_mix` | `[1, 2, 732060]` | the whole clip |
| `seg{0,1}_mix` | `[1, 2, L]` | segment `i` of the clip, `clip[:, i*L : (i+1)*L]`, the model's `mix` |
| `seg{0,1}_spec` | `[1, 4, F, T]` | PyTorch's `_magnitude(_spec(mix))`, the model's `spec` |
| `seg{i}_{model}_stems_time` | `[1, S, 2, L]` | PyTorch's `stems_time` |
| `seg{i}_{model}_stems_spec` | `[1, S, 4, F, T]` | PyTorch's `stems_spec` |
| `seg{i}_{model}_spec_branch` | `[1, S, 2, L]` | PyTorch's `_ispec(_mask(stems_spec))`, what `addSpectralStem` should produce |
| `clip_{model}_output` | `[1, S, 2, 732060]` | `apply_model(split=True, overlap=0.25, shifts=0)` on the whole clip |

Segment 0 has both models; segment 1 only `htdemucs`, to keep the size down. The final per-segment output is not stored: `stems_time + spec_branch` in float32 is exactly the model's output, and the script checks that. The `stems_*` files come from the PyTorch model, not the ONNX export, so they are the reference for both the DSP and the network.

The whole-clip result has no track-level normalization; the test clip has zero mean, so it makes no difference here. The worker applies `demucs/api.py`'s normalization (zero mean, unit variance for the track) like upstream does.
