import { DemucsVariant } from '../model/types';
import { ModelFile } from './modelCache';

type DemucsSpecId = 'htdemucs_fp32' | 'htdemucs_6s_fp32';

export interface ModelSpec extends ModelFile {
  id: DemucsSpecId | 'beat_this' | 'btc';
  name: string;
}

/**
 * Every model comes from our own Hugging Face mirror, pinned to one commit.
 * `bytes` and `sha256` come from the mirror's `manifest.json` at that commit;
 * `scripts/mirror_models.py` builds the mirror. To update, publish a new
 * revision and change `MODEL_REV` and the hashes together.
 */
export const MODEL_REPO = 'ichinaski/chordwave-models';
export const MODEL_REV = '08e4581e505a4654eb2636255f649117924ad262';

/** `VITE_MODEL_BASE_URL` points at another copy of the `onnx/` folder, e.g. a local server for offline work. */
const MODEL_BASE =
  (import.meta.env?.VITE_MODEL_BASE_URL as string | undefined)?.replace(/\/+$/, '') ||
  `https://huggingface.co/${MODEL_REPO}/resolve/${MODEL_REV}/onnx`;

export const MODEL_SPECS: Record<ModelSpec['id'], ModelSpec> = {
  htdemucs_fp32: {
    id: 'htdemucs_fp32',
    name: '4-stem separator',
    url: `${MODEL_BASE}/htdemucs_fp32.onnx`,
    bytes: 176_566_107,
    sha256: 'db2d41455bdc9b2667bc6652aac3c4d1b13a72eb2d0b2427a5bfc4f2d281110a',
  },
  htdemucs_6s_fp32: {
    id: 'htdemucs_6s_fp32',
    name: '6-stem separator',
    url: `${MODEL_BASE}/htdemucs_6s_fp32.onnx`,
    bytes: 116_221_488,
    sha256: 'cbc6c08517f13dcbba81350a353c56f2ff27cf573505b5d84bcb422b73b5eb98',
  },
  beat_this: {
    id: 'beat_this',
    name: 'tempo detector',
    url: `${MODEL_BASE}/beat_this_final0.onnx`,
    bytes: 84_916_187,
    sha256: 'e928206216f6d4f2dc2b8049750725e86a810500af8ddf834e8947efedbddc23',
  },
  btc: {
    id: 'btc',
    name: 'chord detector',
    url: `${MODEL_BASE}/btc_large.onnx`,
    bytes: 13_068_215,
    sha256: '9a5aba725285e5b2e46316d7229774e28b183531fca81bde3156634998228ab9',
  },
};

/**
 * The Demucs file for a variant (fp32). Both share one layout (see
 * docs/demucs-dsp.md): inputs `mix` and `spec`, outputs `stems_time` and `stems_spec`.
 */
export function demucsSpec(variant: DemucsVariant): ModelSpec {
  return MODEL_SPECS[`${variant}_fp32`];
}
