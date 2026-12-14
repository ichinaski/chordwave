import React, { useState } from 'react';
import { isM4AExportSupported } from '../audio/audioExport';
import { estimateChordWaveSizeBytes } from '../storage/chordwaveArchive';
import { supportsNativeFileSave } from '../storage/fileAccess';

interface SaveProjectModalProps {
  defaultTitle: string;
  originalBlob: Blob | null;
  stemCount: number;
  duration: number;
  saving: boolean;
  saveDetail: string;
  onSave: (opts: { title: string; includeAudio: boolean; includeStems: boolean }) => void;
  onClose: () => void;
}

function fmtSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `~${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const SaveProjectModal: React.FC<SaveProjectModalProps> = ({
  defaultTitle,
  originalBlob,
  stemCount,
  duration,
  saving,
  saveDetail,
  onSave,
  onClose,
}) => {
  const m4aOk = isM4AExportSupported();
  const [title, setTitle] = useState(defaultTitle || 'Untitled');
  const [includeAudio, setIncludeAudio] = useState(Boolean(originalBlob));
  const [includeStems, setIncludeStems] = useState(stemCount > 0 && m4aOk);

  const estBytes = estimateChordWaveSizeBytes({
    originalBlob,
    includeAudio,
    includeStems: includeStems && m4aOk,
    stemCount,
    duration,
  });

  return (
    <div className="modal-backdrop" onClick={saving ? undefined : onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <h3>Save Project (.chordwave)</h3>
        <p style={{ margin: 0, fontSize: 12, color: 'var(--text-1)' }}>
          Saves your timeline, chords, sections, tempo grid, track mix, and EQ into a standalone{' '}
          <code>.chordwave</code> file.
          {supportsNativeFileSave()
            ? ' After saving, press Cmd/Ctrl+S to save changes in place.'
            : ''}
        </p>

        <div className="form-row">
          <span>Project Name</span>
          <input
            className="text-input"
            value={title}
            disabled={saving}
            onChange={(e) => setTitle(e.target.value)}
            style={{ width: 220 }}
          />
        </div>

        <label
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 8,
            cursor: originalBlob && !saving ? 'pointer' : 'default',
            opacity: originalBlob ? 1 : 0.45,
          }}
        >
          <input
            type="checkbox"
            checked={includeAudio}
            disabled={!originalBlob || saving}
            onChange={(e) => setIncludeAudio(e.target.checked)}
            style={{ marginTop: 2 }}
          />
          <div className="form-col" style={{ gap: 2 }}>
            <strong>Include original audio</strong>
            <span style={{ fontSize: 11, color: 'var(--text-1)' }}>
              Embeds the original file verbatim so the project opens anywhere. Uncheck for a tiny annotations-only file.
            </span>
          </div>
        </label>

        {stemCount > 0 && (
          <label
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 8,
              cursor: m4aOk && !saving ? 'pointer' : 'default',
              opacity: m4aOk ? 1 : 0.5,
            }}
          >
            <input
              type="checkbox"
              checked={includeStems && m4aOk}
              disabled={!m4aOk || saving}
              onChange={(e) => setIncludeStems(e.target.checked)}
              style={{ marginTop: 2 }}
            />
            <div className="form-col" style={{ gap: 2 }}>
              <strong>Include {stemCount} stems (M4A 256 kbps)</strong>
              <span style={{ fontSize: 11, color: 'var(--text-1)' }}>
                {m4aOk
                  ? 'Reopens stems immediately without re-running separation.'
                  : 'M4A stem encoding requires WebCodecs (unavailable in this browser). Stems can be re-split after opening.'}
              </span>
            </div>
          </label>
        )}

        <div className="form-row" style={{ fontSize: 12, color: 'var(--text-1)' }}>
          <span>Estimated size</span>
          <span className="badge">{fmtSize(estBytes)}</span>
        </div>

        {saving && saveDetail && (
          <div style={{ fontSize: 12, color: '#93c5fd' }}>{saveDetail}</div>
        )}

        <div className="modal-actions">
          <button className="btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={saving || !title.trim()}
            onClick={() =>
              onSave({
                title: title.trim(),
                includeAudio,
                includeStems: includeStems && m4aOk,
              })
            }
          >
            {saving ? 'Saving…' : 'Save .chordwave'}
          </button>
        </div>
      </div>
    </div>
  );
};
