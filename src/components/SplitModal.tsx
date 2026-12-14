import React, { useEffect, useState } from 'react';
import { IS_PHONE, PHONE_MEMORY_WARNING } from '../device';
import { isModelCached } from '../ml/modelCache';
import { demucsSpec } from '../ml/modelRegistry';
import { DemucsVariant } from '../model/types';

const toMb = (bytes: number) => Math.round(bytes / 1048576);

interface SplitModalProps {
  hasStems: boolean;
  webgpuFallback?: boolean;
  onStart: (variant: DemucsVariant) => void;
  onClose: () => void;
}

export const SplitModal: React.FC<SplitModalProps> = ({ hasStems, webgpuFallback = false, onStart, onClose }) => {
  const [variant, setVariant] = useState<DemucsVariant>('htdemucs');
  const [cached4, setCached4] = useState<boolean | null>(null);
  const [cached6, setCached6] = useState<boolean | null>(null);
  const size4Mb = toMb(demucsSpec('htdemucs').bytes);
  const size6Mb = toMb(demucsSpec('htdemucs_6s').bytes);
  const [cpuFallback, setCpuFallback] = useState(false);

  useEffect(() => {
    let active = true;
    const check = async () => {
      const nav = navigator as Navigator & {
        gpu?: { requestAdapter(): Promise<unknown | null> };
      };
      let hasGpu = false;
      if (nav.gpu) {
        const adapter = await nav.gpu.requestAdapter().catch(() => null);
        hasGpu = adapter !== null;
      }
      if (active) setCpuFallback(!hasGpu);

      const [c4, c6] = await Promise.all([
        isModelCached(demucsSpec('htdemucs')),
        isModelCached(demucsSpec('htdemucs_6s')),
      ]);
      if (active) {
        setCached4(c4);
        setCached6(c6);
      }
    };
    check();
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <h3>Split into Stems</h3>

        {IS_PHONE && <div className="split-cpu-warning">{PHONE_MEMORY_WARNING}</div>}

        <div className="form-col" style={{ gap: 8 }}>
          <div
            className={`radio-card ${variant === 'htdemucs' ? 'active' : ''}`}
            onClick={() => setVariant('htdemucs')}
          >
            <div className="form-row">
              <strong>4 Stems</strong>
              <span className={`badge ${cached4 ? 'badge-green' : ''}`}>
                {cached4 === null ? 'Checking…' : cached4 ? 'Ready' : `~${size4Mb} MB download`}
              </span>
            </div>
            <span style={{ fontSize: 12, color: 'var(--text-1)' }}>
              Drums, Bass, Vocals, Other — faster and recommended for most songs.
            </span>
          </div>

          <div
            className={`radio-card ${variant === 'htdemucs_6s' ? 'active' : ''}`}
            onClick={() => setVariant('htdemucs_6s')}
          >
            <div className="form-row">
              <strong>6 Stems</strong>
              <span className={`badge ${cached6 ? 'badge-green' : ''}`}>
                {cached6 === null ? 'Checking…' : cached6 ? 'Ready' : `~${size6Mb} MB download`}
              </span>
            </div>
            <span style={{ fontSize: 12, color: 'var(--text-1)' }}>
              Drums, Bass, Vocals, Guitar, Piano, Other.
            </span>
          </div>
        </div>

        {(cpuFallback || webgpuFallback) && (
          <div className="split-cpu-warning">
            Hardware GPU acceleration is unavailable in this browser; splitting will run on the CPU (4 to 6x slower).
            Chrome or Edge is recommended for faster GPU splitting.
          </div>
        )}

        {hasStems && (
          <div style={{ fontSize: 12, color: '#fbbf24' }}>
            Existing stems will be replaced. Playback stays active while splitting.
          </div>
        )}

        <div className="modal-actions">
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            onClick={() => {
              onStart(variant);
              onClose();
            }}
          >
            Split
          </button>
        </div>
      </div>
    </div>
  );
};
