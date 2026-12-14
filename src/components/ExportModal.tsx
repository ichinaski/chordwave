import React, { useState } from 'react';
import { ExportFormat, isM4AExportSupported } from '../audio/audioExport';
import { SelectionRegion } from '../model/types';

export type M4AQuality = 'standard' | 'high' | 'best';

const M4A_BITRATES: Record<M4AQuality, { label: string; bitrate: number }> = {
  standard: { label: 'Standard (128 kbps)', bitrate: 128_000 },
  high: { label: 'High (192 kbps)', bitrate: 192_000 },
  best: { label: 'Best (256 kbps)', bitrate: 256_000 },
};

interface ExportModalProps {
  defaultFilename: string;
  region: SelectionRegion | null;
  mixSilent: boolean;
  exporting: boolean;
  onExport: (opts: {
    scope: 'full' | 'region';
    format: ExportFormat;
    bitrate: number;
    filename: string;
  }) => void;
  onClose: () => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  defaultFilename,
  region,
  mixSilent,
  exporting,
  onExport,
  onClose,
}) => {
  const m4aOk = isM4AExportSupported();
  const [scope, setScope] = useState<'full' | 'region'>(region ? 'region' : 'full');
  const [format, setFormat] = useState<ExportFormat>(m4aOk ? 'm4a' : 'wav');
  const [quality, setQuality] = useState<M4AQuality>('high');
  const [filename, setFilename] = useState(defaultFilename.replace(/\.[^.]+$/, '') + '-mix');

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <h3>Export Audio</h3>
        <p style={{ margin: 0, fontSize: 12, color: 'var(--text-1)' }}>
          Exports the current mix and EQ (excluding speed and pitch).
        </p>

        <div className="form-row">
          <span>Range</span>
          <select
            className="select-input"
            value={scope}
            onChange={(e) => setScope(e.target.value as 'full' | 'region')}
          >
            <option value="full">Full Recording</option>
            {region && (
              <option value="region">
                Selected Region ({(region.end - region.start).toFixed(1)}s)
              </option>
            )}
          </select>
        </div>

        <div className="form-row">
          <span>Format</span>
          <select
            className="select-input"
            value={format}
            onChange={(e) => setFormat(e.target.value as ExportFormat)}
          >
            <option value="m4a" disabled={!m4aOk}>
              M4A (AAC){!m4aOk ? ' — unavailable in this browser' : ''}
            </option>
            <option value="wav">WAV (16-bit PCM, lossless)</option>
          </select>
        </div>

        {format === 'm4a' && m4aOk && (
          <div className="form-row">
            <span>Quality</span>
            <select
              className="select-input"
              value={quality}
              onChange={(e) => setQuality(e.target.value as M4AQuality)}
            >
              {(Object.keys(M4A_BITRATES) as M4AQuality[]).map((q) => (
                <option key={q} value={q}>
                  {M4A_BITRATES[q].label}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="form-row">
          <span>File Name</span>
          <input
            className="text-input"
            value={filename}
            onChange={(e) => setFilename(e.target.value)}
            style={{ width: 220 }}
          />
        </div>

        {mixSilent && (
          <div style={{ fontSize: 12, color: '#fbbf24' }}>
            All tracks are currently muted. Unmute or solo at least one track to export audio.
          </div>
        )}

        <div className="modal-actions">
          <button className="btn" onClick={onClose} disabled={exporting}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={exporting || mixSilent || !filename.trim()}
            onClick={() =>
              onExport({
                scope,
                format,
                bitrate: M4A_BITRATES[quality].bitrate,
                filename: filename.trim(),
              })
            }
          >
            {exporting ? 'Rendering…' : `Export .${format}`}
          </button>
        </div>
      </div>
    </div>
  );
};
